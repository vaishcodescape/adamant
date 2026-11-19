import {
  type GitBranches,
  type GitCommitResult,
  type GitHunkRequest,
} from '@adamant/desktop-contract'
import { isPlainRefName, relativePathSegments } from './workspace-file-rules.mjs'
import {
  BRANCH_FORMAT,
  commitMessageProblem,
  commitSummary,
  describeWriteFailure,
  hunkPatch,
  parseBranches,
  type GitWrite,
} from './workspace-git-rules.mjs'
import { getWorkspaceStatus, resolveFolder } from './workspace-files'
import { stashChanges, undoPaths } from './workspace-undo.mjs'
import { randomUUID } from 'node:crypto'
import { readGitOutput, writeGitOutput } from './workspaces'

/**
 * The Changes panel's git writes: stage, unstage, move one hunk in or out of the index, commit,
 * and switch branch. These are the only git commands that change anything from the workspace
 * view, and each is named here. Undo all saves a stash before restoring the listed changes.
 * Nothing resets, cleans or pushes.
 *
 * The folder rules are the reads': a saved workspace or one of its worktrees, and paths that are
 * plain paths inside it. Paths go to git after `--` with `--literal-pathspecs`, so a name is
 * never an option or a pattern. A commit runs the repository's hooks, as `git commit` would.
 */

const MAX_PATHS = 2000
const SMALL_OUTPUT_BYTES = 256 * 1024
const PATH_FLAGS = ['--literal-pathspecs', '-c', 'core.fsmonitor=false'] as const
const undoing = new Set<string>()

export async function undoWorkspaceChanges(
  folder: string,
  paths: readonly string[],
): Promise<string> {
  const { root } = await resolveFolder(folder)
  const checked = checkedPaths(paths)
  if (undoing.has(root)) throw new Error('An undo is already running in this folder.')
  undoing.add(root)
  try {
    if (!(await hasCommits(root))) throw new Error('Make a first commit before undoing changes.')
    const status = await getWorkspaceStatus(folder)
    const label = `Adamant Undo all ${randomUUID()}`
    await stashChanges(checked, status, label, async (args, input) => {
      const result = await writeGitOutput(root, args, input)
      if (!result.ok || result.exitCode !== 0) {
        throw new Error(
          `Git could not finish Undo all. Check Git stash for a backup named ${label} before retrying.`,
        )
      }
      return result.stdout
    })
    const remaining = undoPaths(await getWorkspaceStatus(folder))
    if (remaining.some((path) => checked.includes(path))) {
      throw new Error(
        `Some changes remain, possibly in a submodule or from another process. Check Git stash for backup ${label}.`,
      )
    }
    return label
  } finally {
    undoing.delete(root)
  }
}

function checkedPaths(paths: readonly string[]): string[] {
  if (paths.length === 0 || paths.length > MAX_PATHS) throw new Error('Choose files to change.')
  for (const path of paths) {
    if (relativePathSegments(path) === null) throw new Error('That path is not inside the folder.')
  }
  return [...new Set(paths)]
}

async function write(
  root: string,
  task: GitWrite,
  args: readonly string[],
  input?: string,
): Promise<string> {
  const result = await writeGitOutput(root, args, input)
  if (!result.ok) {
    if (result.kind === 'missing')
      throw new Error('Git is not installed, or it is not on the PATH.')
    if (result.kind === 'timeout') throw new Error('Git took too long to answer.')
    throw new Error(describeWriteFailure(task, result.stderr))
  }
  if (result.exitCode !== 0) throw new Error(describeWriteFailure(task, result.stderr))
  return result.stdout
}

async function hasCommits(root: string): Promise<boolean> {
  const head = await readGitOutput(
    root,
    ['rev-parse', '--verify', '--quiet', 'HEAD'],
    SMALL_OUTPUT_BYTES,
  )
  return head.ok && head.exitCode === 0
}

export async function stageWorkspacePaths(folder: string, paths: readonly string[]): Promise<void> {
  const { root } = await resolveFolder(folder)
  // `-A` stages a deletion as well as an edit, for the paths named and nothing else.
  await write(root, 'stage', [...PATH_FLAGS, 'add', '-A', '--', ...checkedPaths(paths)])
}

export async function unstageWorkspacePaths(
  folder: string,
  paths: readonly string[],
): Promise<void> {
  const { root } = await resolveFolder(folder)
  const checked = checkedPaths(paths)
  // Before the first commit there is no HEAD to restore the index from: unstaging is removing
  // the entry from the index, and the file on disk stays.
  const args = (await hasCommits(root))
    ? [...PATH_FLAGS, 'restore', '--staged', '--', ...checked]
    : [...PATH_FLAGS, 'rm', '--cached', '-r', '--quiet', '--', ...checked]
  await write(root, 'unstage', args)
}

export async function applyWorkspaceHunk(request: GitHunkRequest): Promise<void> {
  const { root } = await resolveFolder(request.folder)
  if (relativePathSegments(request.path) === null) {
    throw new Error('That path is not inside the folder.')
  }
  const patch = hunkPatch(request.path, request.hunk)
  if (patch === null) throw new Error('That change cannot be staged on its own. Stage the file.')
  // An unstaged hunk goes into the index as it is; a staged one comes out by applying it in
  // reverse to the index. `--cached` keeps the working tree out of it either way.
  const args = ['apply', '--cached', '--whitespace=nowarn']
  if (request.scope === 'staged') args.push('--reverse')
  await write(root, 'hunk', [...args, '-'], patch)
}

export async function commitWorkspace(folder: string, message: string): Promise<GitCommitResult> {
  const { root } = await resolveFolder(folder)
  const problem = commitMessageProblem(message)
  if (problem !== null) throw new Error(problem)
  const staged = await readGitOutput(
    root,
    [...PATH_FLAGS, 'diff', '--cached', '--quiet', '--no-ext-diff'],
    SMALL_OUTPUT_BYTES,
  )
  if (staged.ok && staged.exitCode === 0) {
    throw new Error('Nothing is staged, so there is nothing to commit.')
  }
  // The message goes in on stdin, so its text is never read as an argument.
  await write(root, 'commit', ['commit', '--cleanup=strip', '--file=-'], message)
  const head = await readGitOutput(root, ['rev-parse', '--short', 'HEAD'], SMALL_OUTPUT_BYTES)
  return {
    commit: head.ok && head.exitCode === 0 ? head.stdout.trim() : '',
    summary: commitSummary(message),
  }
}

export async function listWorkspaceBranches(folder: string): Promise<GitBranches> {
  const { root } = await resolveFolder(folder)
  const listed = await readGitOutput(
    root,
    ['for-each-ref', `--format=${BRANCH_FORMAT}`, 'refs/heads'],
    SMALL_OUTPUT_BYTES,
  )
  if (!listed.ok || listed.exitCode !== 0) throw new Error('Git could not list the branches.')
  const branches = parseBranches(listed.stdout)
  return { current: branches.find((branch) => branch.current)?.name ?? null, branches }
}

export async function switchWorkspaceBranch(
  folder: string,
  branch: string,
  create: boolean,
): Promise<void> {
  const { root } = await resolveFolder(folder)
  if (!isPlainRefName(branch)) throw new Error('That is not a branch name git accepts.')
  if (!create) {
    const { branches } = await listWorkspaceBranches(folder)
    if (!branches.some((known) => known.name === branch)) {
      throw new Error('There is no local branch with that name.')
    }
  }
  // `switch` (not `checkout`) never treats the name as a path, and refuses to overwrite
  // uncommitted changes; `--no-guess` keeps it from making a branch from a remote one unasked.
  await write(root, 'switch', create ? ['switch', '-c', branch] : ['switch', '--no-guess', branch])
}
