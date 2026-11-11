// The Markdown a Sharing panel copies: a heal, or a folder's uncommitted changes, in a form
// that reads well pasted into a pull request, an issue or a chat. Pure and import-free.

export interface SummaryFile {
  readonly path: string
  /** Null where the lines were not counted (a binary file). */
  readonly additions: number | null
  readonly deletions: number | null
}

// A summary is for a person to read; past this many rows it says how many more there are.
const MAX_FILES_LISTED = 40

function fileCount(count: number): string {
  return count === 1 ? '1 file' : `${String(count)} files`
}

function lineTotals(files: ReadonlyArray<SummaryFile>): string {
  const added = files.reduce((sum, file) => sum + (file.additions ?? 0), 0)
  const removed = files.reduce((sum, file) => sum + (file.deletions ?? 0), 0)
  return `+${String(added)} −${String(removed)}`
}

/** A path as inline code. A backtick in the path would end the span, so the fence grows. */
function code(text: string): string {
  return text.includes('`') ? `\`\` ${text} \`\`` : `\`${text}\``
}

function fileRows<File extends SummaryFile>(
  files: ReadonlyArray<File>,
  marker: (file: File) => string,
): string[] {
  const rows = files.slice(0, MAX_FILES_LISTED).map((file) => {
    const counts =
      file.additions === null || file.deletions === null
        ? ''
        : ` (+${String(file.additions)} −${String(file.deletions)})`
    return `- ${marker(file)}${code(file.path)}${counts}`
  })
  if (files.length > MAX_FILES_LISTED) {
    rows.push(`- and ${String(files.length - MAX_FILES_LISTED)} more`)
  }
  return rows
}

export interface HealSummaryInput {
  /** "repo · short sha", as on the heal's tab. */
  readonly title: string
  /** Where the heal stands, in the app's words: "Needs review". */
  readonly status: string
  /** `owner/name`, or null when the repository is not known. */
  readonly repository: string | null
  readonly sourceSha: string
  readonly branch: string
  readonly pullRequest: { readonly number: number; readonly url: string } | null
  /** The files of the patch that passed the sandbox; empty before there is one. */
  readonly files: ReadonlyArray<SummaryFile>
  /** Sandbox attempts, oldest first. */
  readonly sandbox: ReadonlyArray<{ readonly attempt: number; readonly verdict: string }>
}

export function healSummaryMarkdown(input: HealSummaryInput): string {
  const lines = [`## Heal: ${input.title}`, '', `- Status: ${input.status}`]
  if (input.repository !== null) lines.push(`- Repository: ${input.repository}`)
  lines.push(`- Commit: ${code(input.sourceSha)}`, `- Branch: ${code(input.branch)}`)
  lines.push(
    input.pullRequest === null
      ? '- Pull request: none yet'
      : `- Pull request: [#${String(input.pullRequest.number)}](${input.pullRequest.url})`,
  )
  const last = input.sandbox.at(-1)
  if (last !== undefined) {
    const attempts =
      input.sandbox.length === 1 ? '1 attempt' : `${String(input.sandbox.length)} attempts`
    lines.push(`- Sandbox: ${last.verdict} on attempt ${String(last.attempt)} (${attempts})`)
  }
  if (input.files.length > 0) {
    lines.push(
      '',
      `### Patch: ${fileCount(input.files.length)}, ${lineTotals(input.files)}`,
      '',
      ...fileRows(input.files, () => ''),
    )
  }
  return `${lines.join('\n')}\n`
}

export interface WorkspaceSummaryFile extends SummaryFile {
  /** Git's status letter: `M`, `A`, `D`, `?`. */
  readonly status: string
}

export interface WorkspaceSummaryInput {
  readonly name: string
  readonly branch: string | null
  /** `owner/repo`, or null for a folder with no such remote. */
  readonly remote: string | null
  readonly staged: ReadonlyArray<WorkspaceSummaryFile>
  readonly changed: ReadonlyArray<WorkspaceSummaryFile>
  readonly untracked: ReadonlyArray<WorkspaceSummaryFile>
  /** A list was cut by the app before it reached here. */
  readonly truncated: boolean
}

export function workspaceSummaryMarkdown(input: WorkspaceSummaryInput): string {
  const lines = [`## Changes in ${input.name}`, '']
  lines.push(`- Branch: ${input.branch === null ? 'detached HEAD' : code(input.branch)}`)
  if (input.remote !== null) lines.push(`- Repository: ${input.remote}`)
  const groups: ReadonlyArray<readonly [string, ReadonlyArray<WorkspaceSummaryFile>]> = [
    ['Staged', input.staged],
    ['Changed', input.changed],
    ['Untracked', input.untracked],
  ]
  const total = groups.reduce((sum, [, files]) => sum + files.length, 0)
  if (total === 0) {
    lines.push('', 'No uncommitted changes.')
    return `${lines.join('\n')}\n`
  }
  for (const [heading, files] of groups) {
    if (files.length === 0) continue
    lines.push(
      '',
      `### ${heading}: ${fileCount(files.length)}, ${lineTotals(files)}`,
      '',
      ...fileRows(files, (file) => `${file.status} `),
    )
  }
  if (input.truncated) lines.push('', 'The lists above are cut: there are more files than shown.')
  return `${lines.join('\n')}\n`
}
