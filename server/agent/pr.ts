import { summarizePatch } from '../shared/diff.ts'
import { type FailureContext } from './triage.ts'
import { redactText } from './recorder.ts'

export { summarizePatch, type FileChange } from '../shared/diff.ts'

/**
 * Task 4.7: the pull request states the cause, the evidence, the fix, what the
 * sandbox verified, and what it did not. Diagnosis and plan are model output,
 * so both go through redaction before they are published.
 */
export interface PrContent {
  readonly runId: string
  readonly failure: FailureContext
  readonly diagnostics: string
  readonly plan: string
  readonly commands: readonly string[]
  readonly attemptNumber: number
  /** Where the red build was. Absent in older callers; the summary then names less. */
  readonly repository?: { readonly owner: string; readonly name: string; readonly branch: string }
  readonly baseSha?: string
  /** The candidate that passed, for the list of changed files. */
  readonly patch?: string
  readonly kind?: 'ci' | 'cd' | 'security' | 'conflict'
  readonly environment?: string | null
  readonly workflowName?: string | null
  readonly unverifiedCandidate?: boolean
  readonly validationCounts?: {
    readonly passed: number
    readonly failed: number
    readonly skipped: number
    readonly total?: number
  }
  readonly additionalLimitations?: readonly string[]
}

export interface PrReviewPacketSummary {
  readonly runId: string
  readonly kind: 'ci' | 'cd' | 'security' | 'conflict'
  readonly unverifiedCandidate: boolean
  readonly attemptNumber: number
  readonly fileCount: number
  readonly linesAdded: number
  readonly linesRemoved: number
  readonly withinBoundedScope: boolean
  readonly testedCommands: readonly string[]
  readonly validationCounts: {
    readonly passed: number
    readonly failed: number
    readonly skipped: number
    readonly total: number | null
  } | null
  readonly limitations: readonly string[]
  readonly reviewStatus: 'awaiting_human_review'
}

export const MADE_WITH = 'Made with Adamant'

const MAX_SECTION_CHARS = 4_000

function section(text: string): string {
  const clean = redactText(text).trim()
  if (clean.length <= MAX_SECTION_CHARS) return clean || '_not recorded_'
  return `${clean.slice(0, MAX_SECTION_CHARS)}\n\n_(truncated)_`
}

/**
 * At most `max` characters, ending at a word boundary when one falls in the last third: a title
 * cut mid-word ("an instance of "RangeE...") reads as a typo. A string with no such space is cut
 * where it reaches `max`.
 */
function cutAtWord(text: string, max: number): string {
  const cut = text.slice(0, max)
  const space = cut.lastIndexOf(' ')
  return (space >= (max * 2) / 3 ? cut.slice(0, space) : cut).replace(/[\s,;:]+$/, '')
}

export function buildPrTitle(
  failure: FailureContext,
  kind?: 'ci' | 'cd' | 'security' | 'conflict',
): string {
  if (kind === 'security') {
    const text = failure.firstError ?? failure.failingTests[0] ?? ''
    const bumpMatch =
      text.match(/(?:upgrade|bump)\s+([@\w\-/@]+)\s+to\s+(?:at least\s+)?([0-9a-zA-Z._\-+]+)/i) ??
      text.match(/vulnerability in\s+([@\w\-/@]+).*?fixed in\s+([0-9a-zA-Z._\-+]+)/i)
    if (bumpMatch && bumpMatch[1] && bumpMatch[2]) {
      const pkg = bumpMatch[1].trim()
      const ver = bumpMatch[2].replace(/[.,;]+$/, '').trim()
      return `Security: bump ${pkg} to ${ver}`
    }
    return 'Security: bump dependency to fixed version'
  }

  const subject = failure.firstError ?? failure.failingTests[0] ?? 'failing CI check'
  const oneLine = redactText(subject).split('\n')[0]?.trim() ?? 'failing CI check'
  const trimmed = oneLine.length > 60 ? `${cutAtWord(oneLine, 57)}...` : oneLine

  if (kind === 'cd') {
    return `Fix deploy: ${trimmed}`
  }
  return `fix: ${trimmed}`
}

export function buildCommitMessage(
  failure: FailureContext,
  runId: string,
  kind?: 'ci' | 'cd' | 'security' | 'conflict',
): string {
  return [buildPrTitle(failure, kind), '', `Adamant run ${runId}.`, '', MADE_WITH].join('\n')
}

function shortSha(sha: string): string {
  return sha.slice(0, 7)
}

function summary(content: PrContent): string {
  const error = content.failure.firstError
    ? `\`${redactText(content.failure.firstError).split('\n')[0]?.trim() ?? ''}\``
    : 'a failing check'
  const where = content.repository
    ? ` on \`${content.repository.branch}\`${content.baseSha ? ` at ${shortSha(content.baseSha)}` : ''}`
    : ''
  const attempts =
    content.attemptNumber > 1
      ? ` It took ${content.attemptNumber} attempts to find one that held.`
      : ''

  if (content.kind === 'cd') {
    const envInfo = content.environment ? ` for environment \`${content.environment}\`` : ''
    const wfInfo = content.workflowName ? ` in workflow \`${content.workflowName}\`` : ''
    return [
      `Deploy workflow failed${where}${wfInfo}${envInfo} with ${error}. This PR fixes it.`,
      '',
      `Adamant read the failing deploy log, found the cause, and wrote the change below. The change passed the project's checks in a sealed container before this PR was opened. Deploy fixes always wait for human review.${attempts}`,
    ].join('\n')
  }

  if (content.kind === 'security') {
    return [
      `Security vulnerability detected${where} with ${error}. This PR upgrades the dependency to a fixed version.`,
      '',
      `Adamant identified the vulnerability via OSV.dev and upgraded the package in a sealed container. Security fixes always wait for human review.${attempts}`,
    ].join('\n')
  }

  return [
    `CI failed${where} with ${error}. This PR fixes it.`,
    '',
    `Adamant read the failing log, found the cause, and wrote the change below. The change passed the project's checks in a sealed container before this PR was opened.${attempts}`,
  ].join('\n')
}

function changes(patch: string | undefined): string {
  const files = patch ? summarizePatch(patch) : []
  if (files.length === 0) return '_See the diff._'
  return files.map((file) => `- \`${file.path}\` (+${file.added} −${file.removed})`).join('\n')
}

function footer(content: PrContent): string {
  const lines = [`Run \`${content.runId}\``]
  if (content.repository && content.baseSha) {
    const repo = `${content.repository.owner}/${content.repository.name}`
    lines.push(
      `[failing commit ${shortSha(content.baseSha)}](https://github.com/${repo}/commit/${content.baseSha})`,
    )
  }
  return [lines.join(' · '), '', `🛠️ ${MADE_WITH}`].join('\n')
}

export function buildPrReviewPacketSummary(content: PrContent): PrReviewPacketSummary {
  const files = content.patch ? summarizePatch(content.patch) : []
  const linesAdded = files.reduce((sum, file) => sum + file.added, 0)
  const linesRemoved = files.reduce((sum, file) => sum + file.removed, 0)
  const limitations: string[] = [
    'Scope excludes checks outside recorded sandbox commands.',
    'Requires human reviewer approval prior to merge.',
  ]
  if (content.unverifiedCandidate) {
    limitations.unshift(
      'Automated security oracle was inconclusive; manual exploit verification is required.',
    )
  }
  if ((content.validationCounts?.skipped ?? 0) > 0) {
    limitations.push(`${content.validationCounts?.skipped} test(s) were skipped during validation.`)
  }
  for (const note of content.additionalLimitations ?? []) {
    const clean = redactText(note).trim()
    if (clean.length > 0 && !limitations.includes(clean)) {
      limitations.push(clean)
    }
  }
  return {
    runId: content.runId,
    kind: content.kind ?? 'ci',
    unverifiedCandidate: content.unverifiedCandidate === true,
    attemptNumber: content.attemptNumber,
    fileCount: files.length,
    linesAdded,
    linesRemoved,
    withinBoundedScope: files.length <= 3 && linesAdded + linesRemoved <= 150,
    testedCommands: [...content.commands],
    validationCounts: content.validationCounts
      ? {
          passed: content.validationCounts.passed,
          failed: content.validationCounts.failed,
          skipped: content.validationCounts.skipped,
          total: content.validationCounts.total ?? null,
        }
      : null,
    limitations,
    reviewStatus: 'awaiting_human_review',
  }
}

export function buildPrBody(content: PrContent): string {
  const tests =
    content.failure.failingTests.length > 0
      ? content.failure.failingTests.map((name) => `- \`${name}\``).join('\n')
      : '- _none named in the log_'

  const unverifiedBanner = content.unverifiedCandidate
    ? [
        '> [!WARNING]',
        '> ### ⚠️ [UNVERIFIED CANDIDATE]',
        '> Automated security oracle was inconclusive (unsupported framework or missing static test assets). CI regression tests passed, but runtime exploit neutralization must be manually verified before merging.',
        '',
      ]
    : []

  const optionalCountsLine = content.validationCounts
    ? [
        `- Counts: \`${content.validationCounts.passed} passed\`, \`${content.validationCounts.failed} failed\`, \`${content.validationCounts.skipped} skipped\`${content.validationCounts.total !== undefined ? ` (${content.validationCounts.total} total)` : ''}`,
      ]
    : []

  const extraNotChecked = (content.additionalLimitations ?? [])
    .map((item) => redactText(item).trim())
    .filter((item) => item.length > 0)
    .map((item) => `- ${item}`)

  return [
    ...unverifiedBanner,
    '## Summary',
    summary(content),
    '',
    '## Changes',
    changes(content.patch),
    '',
    '## Cause',
    section(content.diagnostics),
    '',
    '## Evidence',
    `- First error: \`${redactText(content.failure.firstError ?? 'not identified')}\``,
    `- Location: \`${content.failure.location ?? 'not identified'}\``,
    '- Failing tests:',
    tests,
    '',
    '## Fix',
    section(content.plan),
    '',
    '## Verified',
    `Candidate ${content.attemptNumber} passed in a sealed container with the network off:`,
    ...content.commands.map((command) => `- \`${command}\``),
    ...optionalCountsLine,
    '',
    '## Not checked',
    '- Anything outside those commands: other workflows, runtime behaviour, and performance.',
    '- No human reviewed this change before it was opened.',
    ...extraNotChecked,
    '',
    '---',
    footer(content),
  ].join('\n')
}
