import { createHash } from 'node:crypto'
import { tool, type StructuredTool } from '@langchain/core/tools'
import { z } from 'zod'
import { type GitProvider, type SandboxProvider } from './deps.ts'
import { normalizePatch } from './patch.ts'
import { redactText, type RunRecorder } from './recorder.ts'
import { isSensitiveRepositoryFile } from './sensitive-paths.ts'
import { ToolDeniedError } from './tools.ts'

export type Workbench = Pick<
  GitProvider,
  'listFiles' | 'search' | 'readFile' | 'applyPatch' | 'resetToBase'
>
export const REPOSITORY_TOOLS = ['list_files', 'read_repo_file', 'search', 'try_patch'] as const
const MAX_LISTED = 400
const MAX_READ_LINES = 400
const MAX_SEARCH_LINES = 120
const MAX_LINE_CHARS = 300
const MAX_TRY_OUTPUT_CHARS = 8_000
const clip = (line: string) =>
  line.length > MAX_LINE_CHARS ? `${line.slice(0, MAX_LINE_CHARS)}…` : line

/** A repository-relative path. Backslashes are separators. Drive and absolute paths are refused. */
export function isRepositoryRelativePath(value: string): boolean {
  const normalized = value.replace(/\\/g, '/')
  if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) return false
  return normalized.length > 0 && !normalized.split('/').includes('..')
}

const repoPath = z
  .string()
  .min(1)
  .max(500)
  .refine(
    isRepositoryRelativePath,
    'Use a path relative to the repository, without parent traversal',
  )

/** Reads can overlap; a patch trial owns the checkout until its reset finishes. */
export class WorkbenchLock {
  private writer: Promise<unknown> = Promise.resolve()
  private readers = new Set<Promise<unknown>>()

  read<T>(call: () => Promise<T>): Promise<T> {
    const result = this.writer.then(call)
    this.readers.add(result)
    void result.then(
      () => this.readers.delete(result),
      () => this.readers.delete(result),
    )
    return result
  }

  write<T>(call: () => Promise<T>): Promise<T> {
    const result = Promise.allSettled([this.writer, ...this.readers]).then(call)
    this.writer = result.then(
      () => {},
      () => {},
    )
    return result
  }
}

/** list_files, read_file and search. Read-only; both agents get them. */
export function readTools(bench: Workbench): StructuredTool[] {
  const listFiles = tool(
    async ({ under }) => {
      const prefix = under
        ? under.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/?$/, '/')
        : ''
      const files = (await bench.listFiles()).filter(
        (file) => file.startsWith(prefix) && !isSensitiveRepositoryFile(file),
      )
      if (files.length === 0) return `No tracked files under ${under ?? 'the root'}.`
      const shown = redactText(files.slice(0, MAX_LISTED).map(clip).join('\n'))
      return files.length > MAX_LISTED
        ? `${shown}\n… ${files.length - MAX_LISTED} more; narrow it with "under".`
        : shown
    },
    {
      name: 'list_files',
      description: 'List tracked files in the repository, or only those under one directory.',
      schema: z.object({
        under: z
          .string()
          .max(300)
          .nullable()
          .describe('A directory such as "src/", or null for the whole repository.'),
      }),
    },
  )

  const readFile = tool(
    async ({ path, startLine, lineCount }) => {
      if (isSensitiveRepositoryFile(path)) {
        return `Access denied: sensitive credential or key files (${path}) are excluded from model context.`
      }
      const file = await bench.readFile(path)
      if (!file || isSensitiveRepositoryFile(file.path)) {
        return `No such file in the repository: ${path}`
      }
      const lines = file.text.split('\n')
      const from = Math.min(startLine ?? 1, Math.max(lines.length, 1))
      const to = Math.min(lines.length, from - 1 + (lineCount ?? MAX_READ_LINES))
      const body = lines
        .slice(from - 1, to)
        .map((line, index) => `${String(from + index).padStart(5)}  ${clip(line)}`)
        .join('\n')
      return redactText(`${file.path} (lines ${from}-${to} of ${lines.length})\n${body}`)
    },
    {
      name: 'read_repo_file',
      description: 'Read a file from the repository, with line numbers.',
      schema: z.object({
        path: repoPath.describe('Path from the repository root.'),
        startLine: z.number().int().min(1).nullable().describe('First line, 1-based; null for 1.'),
        lineCount: z
          .number()
          .int()
          .min(1)
          .max(MAX_READ_LINES)
          .nullable()
          .describe(`How many lines; null for up to ${MAX_READ_LINES}.`),
      }),
    },
  )

  const search = tool(
    async ({ text }) => {
      const lines = (await bench.search(text)).split('\n').filter((line) => {
        if (!line) return false
        const filePart = line.split(':', 1)[0] ?? ''
        return !isSensitiveRepositoryFile(filePart)
      })
      if (lines.length === 0) return 'No matches.'
      const shown = lines.slice(0, MAX_SEARCH_LINES).map(clip).join('\n')
      return redactText(
        lines.length > MAX_SEARCH_LINES
          ? `${shown}\n… ${lines.length - MAX_SEARCH_LINES} more matches; search for something narrower.`
          : shown,
      )
    },
    {
      name: 'search',
      description: 'Find lines in tracked files that contain this exact text.',
      schema: z.object({ text: z.string().min(2).max(200) }),
    },
  )

  return [listFiles, readFile, search] as StructuredTool[]
}

/**
 * try_patch: apply a candidate to the clean base, run the sandbox, put the base back.
 * Bounded per patch request, logged as a tool call, and put on the feed so the
 * terminal shows the agent working.
 */
export function tryPatchTool(
  bench: Workbench,
  sandbox: SandboxProvider,
  recorder: RunRecorder,
  tries: number,
  /** The failing tests, run first on every try; the suite still decides a pass. */
  focus: readonly string[] = [],
  onCandidateTested?: (hash: string) => void,
): StructuredTool {
  let used = 0
  return tool(
    async ({ patch }) => {
      if (used >= tries) {
        return `No sandbox tries left (${tries} used). Return your best diff now.`
      }
      used += 1
      const attempt = used
      const diff = normalizePatch(patch)
      const candidateHash = createHash('sha256').update(diff).digest('hex')
      onCandidateTested?.(candidateHash)
      const startedAt = new Date()
      try {
        try {
          await bench.applyPatch(diff)
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error)
          if (error instanceof ToolDeniedError) {
            // The diff lined up; the policy said no. Matching its lines again won't help.
            await recorder.audit('run.agent_tried', { try: attempt, verdict: 'refused' })
            return redactText(reason)
          }
          await recorder.audit('run.agent_tried', { try: attempt, verdict: 'did not apply' })
          return `The diff did not apply: ${redactText(reason)}\nRead the files again and match their lines exactly.`
        }
        const outcome = sandbox.quickCheck
          ? await sandbox.quickCheck({
              candidateHash,
              ...(focus.length > 0 ? { focus } : {}),
            })
          : await sandbox.runValidation({
              attemptNumber: 0,
              candidateHash,
              ...(focus.length > 0 ? { focus } : {}),
            })
        await recorder.toolInvocation({
          tool: 'sandbox_try_patch',
          args: { try: attempt, bytes: diff.length, verdict: outcome.verdict },
          outcome: 'ok',
          startedAt,
        })
        await recorder.audit('run.agent_tried', { try: attempt, verdict: outcome.verdict })
        if (outcome.verdict === 'pass') return 'pass: the checks passed with this diff.'
        const output = redactText(outcome.output)
        if (outcome.baseInstallFailed) {
          // Otherwise the model reads the installer's error as a verdict on its diff and
          // rewrites a fix that was never run.
          return `error: the dependency install fails on the original code too, so this diff was not tested and no diff can be. Do not change your fix because of this. Return your best diff.\n${output.slice(-MAX_TRY_OUTPUT_CHARS)}`
        }
        return `${outcome.verdict}: the checks did not pass.\n${output.slice(-MAX_TRY_OUTPUT_CHARS)}`
      } finally {
        // The next read_file must see the original code, not this candidate.
        await bench.resetToBase()
      }
    },
    {
      name: 'try_patch',
      description:
        'Apply a full unified diff to the original code and run a quick check on the failing tests and failed CI steps. Every try resets to the original code. The full test suite runs once after repair finishes; this is not the publication gate.',
      schema: z.object({ patch: z.string().min(1).max(200_000) }),
    },
  )
}
