import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  EMPTY_SCAN_ACTIVITY,
  foldScanActivity,
  heartbeat,
  stepVerb,
} from '../../../apps/desktop/src/renderer/lib/performance/scan-activity.ts'

const tasks = [
  { id: 't1', name: 'perf-hot-paths' },
  { id: 't2', name: 'perf-io' },
  { id: 't3', name: 'perf-ranker' },
].map((task) => ({
  ...task,
  runId: 'r',
  prompt: '',
  harness: 'codex',
  status: 'running' as const,
  attempt: 1,
  output: null,
  error: null,
}))

function event(
  sequence: number,
  taskId: string | null,
  type: string,
  payload: Record<string, unknown>,
) {
  return { sequence, taskId, type, at: 1_000 * sequence, payload }
}

describe('foldScanActivity', () => {
  it('counts each agent.tool event under its agent and keeps the last step', () => {
    const activity = foldScanActivity(EMPTY_SCAN_ACTIVITY, {
      tasks,
      events: [
        event(1, null, 'workflow.started', {}),
        event(2, 't1', 'agent.started', {}),
        event(3, 't1', 'agent.tool', {
          name: 'shell',
          detail: 'rg -n useEffect src',
          outcome: 'ok',
        }),
        event(4, 't2', 'agent.tool', { name: 'read_file', outcome: 'ok' }),
        event(5, 't1', 'agent.tool', { name: 'read', detail: 'src/db/query.ts', outcome: 'error' }),
      ],
    })
    assert.equal(activity.cursor, 5)
    assert.equal(activity.agents['perf-hot-paths']?.steps, 2)
    assert.deepEqual(activity.agents['perf-hot-paths']?.last, {
      tool: 'read',
      detail: 'src/db/query.ts',
      ok: false,
      at: 5_000,
    })
    assert.deepEqual(activity.agents['perf-hot-paths']?.ticks, [3_000, 5_000])
    assert.equal(activity.agents['perf-io']?.last?.detail, null)
    assert.equal(activity.agents['perf-ranker'], undefined)
  })

  it('skips events at or before the cursor, so a repeated snapshot is harmless', () => {
    const first = foldScanActivity(EMPTY_SCAN_ACTIVITY, {
      tasks,
      events: [event(1, 't1', 'agent.tool', { name: 'grep', outcome: 'ok' })],
    })
    const again = foldScanActivity(first, {
      tasks: [],
      events: [
        event(1, 't1', 'agent.tool', { name: 'grep', outcome: 'ok' }),
        event(2, 't1', 'agent.tool', { name: 'glob', outcome: 'ok' }),
      ],
    })
    assert.equal(again.agents['perf-hot-paths']?.steps, 2)
    assert.equal(again.cursor, 2)
  })

  it('ignores steps of a task it has not been told about', () => {
    const activity = foldScanActivity(EMPTY_SCAN_ACTIVITY, {
      tasks: [],
      events: [event(1, 'unknown', 'agent.tool', { name: 'grep', outcome: 'ok' })],
    })
    assert.deepEqual(activity.agents, {})
    assert.equal(activity.cursor, 1)
  })

  it('keeps only the most recent ticks', () => {
    const events = Array.from({ length: 80 }, (_, index) =>
      event(index + 1, 't1', 'agent.tool', { name: 'grep', outcome: 'ok' }),
    )
    const activity = foldScanActivity(EMPTY_SCAN_ACTIVITY, { tasks, events })
    assert.equal(activity.agents['perf-hot-paths']?.steps, 80)
    assert.equal(activity.agents['perf-hot-paths']?.ticks.length, 60)
    assert.equal(activity.agents['perf-hot-paths']?.ticks.at(-1), 80_000)
  })
})

describe('heartbeat', () => {
  it('buckets ticks by age, newest bucket last, and drops ticks outside the window', () => {
    // A 12s window in 4 buckets of 3s, read at t = 12s.
    const counts = heartbeat([0, 500, 1_000, 6_500, 11_000, 11_900, 20_000], 12_000, 4, 12_000)
    assert.deepEqual(counts, [2, 0, 1, 2])
  })
})

describe('stepVerb', () => {
  it('names known tools and falls back to the tool name', () => {
    assert.equal(stepVerb('read_file'), 'Reading')
    assert.equal(stepVerb('grep'), 'Searching')
    assert.equal(stepVerb('read_dependency'), 'Reading the other scans')
    assert.equal(stepVerb('mcp_custom_tool'), 'mcp custom tool')
  })
})
