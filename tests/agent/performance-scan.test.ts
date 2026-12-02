import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { parsePerfReport, PERF_MAX_FINDINGS, rankPerfFindings } from '@adamant/contract'
import { performanceWorkflow } from '../../server/orchestrator/contract.ts'

const finding = (overrides: Record<string, unknown> = {}) => ({
  title: 'Query per row',
  impact: 'medium',
  category: 'database',
  file: 'server/api/services/runStore.ts',
  line: 120,
  evidence: 'Loads each run in its own query inside a loop.',
  fix: 'Load them in one query with inArray.',
  effort: 'small',
  ...overrides,
})

describe('performance scan', () => {
  it('builds a read-only scan: two scanners, then a ranker that reads both', () => {
    const workflow = performanceWorkflow('00000000-0000-4000-8000-000000000001', 'perf:abc:1')
    assert.deepEqual(
      workflow.tasks.map((task) => [task.name, task.dependsOn]),
      [
        ['perf-hot-paths', []],
        ['perf-io', []],
        ['perf-ranker', ['perf-hot-paths', 'perf-io']],
      ],
    )
    for (const task of workflow.tasks) assert.equal(task.harness, 'deepagents')
  })

  it('reads the ranker report even when it is wrapped in prose or a fence', () => {
    const summary = `Here is the report:\n\`\`\`json\n${JSON.stringify({
      findings: [finding()],
    })}\n\`\`\``
    assert.deepEqual(
      parsePerfReport(summary)?.map((item) => item.title),
      ['Query per row'],
    )
    // A brace in the sentence is not the report. The object after it still is, and so is
    // one whose impact differs only by case. Evidence may itself contain braces.
    const wrapped = `I looked at {cpu} costs.\n${JSON.stringify({
      findings: [finding({ impact: 'High', evidence: 'uses a map {id: row} in a loop' })],
    })}\nSee {the hot path}.`
    const parsed = parsePerfReport(wrapped)
    assert.equal(parsed?.length, 1)
    assert.equal(parsed?.[0]?.impact, 'high')
    assert.equal(parsed?.[0]?.evidence, 'uses a map {id: row} in a loop')
    assert.equal(parsePerfReport('No report at all'), null)
    assert.equal(parsePerfReport('I looked at {cpu} and found nothing to report'), null)
    assert.equal(parsePerfReport('{"findings": "none"}'), null)
  })

  it('ranks worst impact first and the cheapest fix first within an impact', () => {
    const ranked = rankPerfFindings(
      parsePerfReport(
        JSON.stringify({
          findings: [
            finding({ title: 'low', impact: 'low' }),
            finding({ title: 'high, large fix', impact: 'high', effort: 'large', line: 1 }),
            finding({ title: 'critical', impact: 'critical', line: 2 }),
            finding({ title: 'high, small fix', impact: 'high', effort: 'small', line: 3 }),
          ],
        }),
      ) ?? [],
    )
    assert.deepEqual(
      ranked.map((item) => item.title),
      ['critical', 'high, small fix', 'high, large fix', 'low'],
    )
  })

  it('drops findings it cannot trust and keeps the rest', () => {
    const parsed = parsePerfReport(
      JSON.stringify({
        findings: [
          finding({ file: '/etc/passwd' }),
          finding({ file: '../outside.ts' }),
          finding({ impact: 'catastrophic' }),
          finding({ title: '' }),
          finding({ category: 'quantum', effort: 'enormous', line: 'twelve' }),
          finding(),
        ],
      }),
    )
    // The odd category, effort and line fall back instead of losing the finding, and the
    // cheaper of the two equal-impact fixes ranks first.
    assert.equal(parsed?.length, 2)
    assert.deepEqual(
      parsed?.map((item) => [item.category, item.effort, item.line]),
      [
        ['database', 'small', 120],
        ['other', 'medium', null],
      ],
    )
  })

  it('caps the report', () => {
    const many = Array.from({ length: 40 }, (_, index) => finding({ line: index + 1 }))
    assert.equal(parsePerfReport(JSON.stringify({ findings: many }))?.length, PERF_MAX_FINDINGS)
  })
})
