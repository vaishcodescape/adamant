import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  cursorTokensFromLedger,
  claudeUsageFromStats,
  codexUsageFromRollout,
  cursorActivityFromRows,
  usageWindowLabel,
} from '../../apps/desktop/src/main/provider-usage.mts'

const MTIME = Date.parse('2026-11-10T09:00:00.000Z')

function tokenCount(timestamp: string | null, rateLimits: unknown): string {
  return JSON.stringify({
    ...(timestamp === null ? {} : { timestamp }),
    type: 'event_msg',
    payload: { type: 'token_count', info: null, rate_limits: rateLimits },
  })
}

const account = (primary: number, secondary: number) => ({
  limit_id: 'codex',
  primary: { used_percent: primary, window_minutes: 300, resets_at: 1794389987 },
  secondary: { used_percent: secondary, window_minutes: 10080, resets_at: 1794731012 },
})

describe('usageWindowLabel', () => {
  it('names the two windows Codex ships with', () => {
    assert.equal(usageWindowLabel(300), '5h limit')
    assert.equal(usageWindowLabel(10080), 'Weekly limit')
  })

  it('names any other window by its length in hours or days', () => {
    assert.equal(usageWindowLabel(60), '1h limit')
    assert.equal(usageWindowLabel(90), '1.5h limit')
    assert.equal(usageWindowLabel(1440), '1d limit')
    assert.equal(usageWindowLabel(3 * 1440), '3d limit')
    assert.equal(usageWindowLabel(45), '45m limit')
  })

  it('falls back to a plain name when the length is missing or nonsense', () => {
    for (const minutes of [null, 0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.equal(usageWindowLabel(minutes), 'Usage limit')
    }
  })
})

describe('codexUsageFromRollout', () => {
  it('reads the newest snapshot in the tail, not the first', () => {
    const tail = [
      tokenCount('2026-11-10T10:00:00.000Z', account(12, 30)),
      JSON.stringify({ timestamp: '2026-11-10T10:30:00.000Z', type: 'response_item', payload: {} }),
      tokenCount('2026-11-10T11:00:00.000Z', account(47, 32)),
      '',
    ].join('\n')
    const snapshot = codexUsageFromRollout(tail, MTIME)
    assert.equal(snapshot?.capturedAt, Date.parse('2026-11-10T11:00:00.000Z'))
    assert.deepEqual(snapshot?.windows, [
      {
        key: 'primary',
        label: '5h limit',
        usedPercent: 47,
        resetsAt: 1794389987000,
        durationMinutes: 300,
      },
      {
        key: 'secondary',
        label: 'Weekly limit',
        usedPercent: 32,
        resetsAt: 1794731012000,
        durationMinutes: 10080,
      },
    ])
  })

  it('counts resets_in_seconds from the moment the line was written', () => {
    const written = '2026-03-01T08:00:00.000Z'
    const tail = tokenCount(written, {
      primary: { used_percent: 10, window_minutes: 300, resets_in_seconds: 3600 },
      secondary: { used_percent: 5, window_minutes: 10080, resets_in_seconds: 0 },
    })
    const snapshot = codexUsageFromRollout(tail, MTIME)
    assert.deepEqual(
      snapshot?.windows.map((window) => window.resetsAt),
      [Date.parse(written) + 3_600_000, Date.parse(written)],
    )
  })

  it('uses the file time when a line carries no timestamp of its own', () => {
    const tail = tokenCount(null, {
      primary: { used_percent: 10, window_minutes: 300, resets_in_seconds: 60 },
    })
    const snapshot = codexUsageFromRollout(tail, MTIME)
    assert.equal(snapshot?.capturedAt, MTIME)
    assert.equal(snapshot?.windows[0]?.resetsAt, MTIME + 60_000)
  })

  it('skips malformed lines, a cut first line and half-shaped windows', () => {
    const whole = tokenCount('2026-11-10T11:00:00.000Z', {
      primary: { used_percent: 'lots', window_minutes: 300 },
      secondary: { used_percent: 21.5, window_minutes: 10080, resets_at: 'soon' },
    })
    const tail = [
      whole.slice(20),
      whole,
      '{"payload":{"rate_limits":',
      'not json at all "rate_limits"',
      '[1,2,3]',
    ].join('\n')
    const snapshot = codexUsageFromRollout(tail, MTIME)
    assert.deepEqual(snapshot?.windows, [
      {
        key: 'secondary',
        label: 'Weekly limit',
        usedPercent: 21.5,
        resetsAt: null,
        durationMinutes: 10080,
      },
    ])
  })

  it('looks past a newer snapshot that holds no window', () => {
    const tail = [
      tokenCount('2026-11-10T10:00:00.000Z', account(97, 24)),
      tokenCount('2026-11-10T10:05:00.000Z', { limit_id: 'codex', primary: null, secondary: null }),
    ].join('\n')
    const snapshot = codexUsageFromRollout(tail, MTIME)
    assert.equal(snapshot?.capturedAt, Date.parse('2026-11-10T10:00:00.000Z'))
    assert.equal(snapshot?.windows[0]?.usedPercent, 97)
  })

  it('reads the account limit only, not one metered under another id', () => {
    const tail = [
      tokenCount('2026-11-10T10:00:00.000Z', account(40, 20)),
      tokenCount('2026-11-10T10:05:00.000Z', { ...account(99, 99), limit_id: 'premium' }),
    ].join('\n')
    assert.equal(codexUsageFromRollout(tail, MTIME)?.windows[0]?.usedPercent, 40)
  })

  it('finds a snapshot nested deeper in the payload, but never inside message content', () => {
    const nested = JSON.stringify({
      timestamp: '2026-01-05T10:00:00.000Z',
      payload: { info: { rate_limits: account(8, 3) } },
    })
    assert.equal(codexUsageFromRollout(nested, MTIME)?.windows[0]?.usedPercent, 8)
    const quoted = JSON.stringify({
      timestamp: '2026-01-05T10:00:00.000Z',
      payload: { content: [{ rate_limits: account(77, 77) }] },
    })
    assert.equal(codexUsageFromRollout(quoted, MTIME), null)
  })

  it('returns only the numbers, whatever else the lines hold', () => {
    const secret = 'please keep this private'
    const tail = [
      JSON.stringify({ type: 'response_item', payload: { text: `${secret} "rate_limits"` } }),
      JSON.stringify({
        timestamp: '2026-11-10T11:00:00.000Z',
        payload: { note: secret, rate_limits: { ...account(47, 32), plan_type: secret } },
      }),
    ].join('\n')
    const snapshot = codexUsageFromRollout(tail, MTIME)
    assert.ok(snapshot)
    assert.ok(!JSON.stringify(snapshot).includes(secret))
    assert.deepEqual(Object.keys(snapshot), ['windows', 'capturedAt'])
  })

  it('is null for a tail with no reading', () => {
    assert.equal(codexUsageFromRollout('', MTIME), null)
    assert.equal(codexUsageFromRollout('{"type":"session_meta"}\n', MTIME), null)
  })
})

describe('claudeUsageFromStats', () => {
  const now = new Date(2026, 10, 11, 15, 30)

  it('orders models by total tokens, largest first', () => {
    const reading = claudeUsageFromStats(
      JSON.stringify({
        modelUsage: {
          small: { inputTokens: 1, outputTokens: 2, cacheReadInputTokens: 3 },
          large: {
            inputTokens: 10,
            outputTokens: 20,
            cacheReadInputTokens: 3000,
            cacheCreationInputTokens: 400,
          },
          medium: { inputTokens: 500, outputTokens: 500 },
          unused: { inputTokens: 0, outputTokens: 0 },
          broken: 'not an object',
        },
      }),
      now,
    )
    assert.deepEqual(
      reading?.models.map((model) => model.model),
      ['large', 'medium', 'small'],
    )
    assert.deepEqual(reading?.models[0], {
      model: 'large',
      inputTokens: 10,
      outputTokens: 20,
      cacheReadTokens: 3000,
      cacheWriteTokens: 400,
    })
    assert.deepEqual(reading?.daily, [])
  })

  it('always returns 14 days, oldest first, with unused days as zeros', () => {
    const reading = claudeUsageFromStats(
      JSON.stringify({
        lastComputedDate: '2026-11-11',
        dailyModelTokens: [
          { date: '2026-11-11', tokensByModel: { a: 1_000, b: 200 } },
          { date: '2026-11-09', tokensByModel: { a: 50 } },
          { date: '2026-10-01', tokensByModel: { a: 999_999 } },
        ],
        dailyActivity: [{ date: '2026-11-11', messageCount: 12, sessionCount: 2 }],
      }),
      now,
    )
    assert.equal(reading?.daily.length, 14)
    assert.equal(reading?.daily[0]?.date, '2026-10-29')
    assert.deepEqual(reading?.daily.slice(-3), [
      { date: '2026-11-09', tokens: 50, messages: 0, sessions: 0 },
      { date: '2026-11-10', tokens: 0, messages: 0, sessions: 0 },
      { date: '2026-11-11', tokens: 1_200, messages: 12, sessions: 2 },
    ])
    // The October day is outside the window, so it is not counted anywhere.
    assert.equal(
      reading?.daily.reduce((sum, day) => sum + day.tokens, 0),
      1_250,
    )
  })

  it('ends on the last day Claude Code counted when the cache is older than today', () => {
    const reading = claudeUsageFromStats(
      JSON.stringify({
        lastComputedDate: '2026-10-21',
        dailyModelTokens: [{ date: '2026-10-20', tokensByModel: { a: 7 } }],
      }),
      now,
    )
    assert.equal(reading?.daily.length, 14)
    assert.equal(reading?.daily.at(-1)?.date, '2026-10-21')
    assert.equal(reading?.daily.at(-2)?.tokens, 7)
  })

  it('never runs past today, whatever dates the file claims', () => {
    const reading = claudeUsageFromStats(
      JSON.stringify({
        lastComputedDate: '2031-01-01',
        dailyModelTokens: [
          { date: '2026-11-11', tokensByModel: { a: 3 } },
          { date: '2030-05-05', tokensByModel: { a: 4 } },
        ],
      }),
      now,
    )
    assert.equal(reading?.daily.at(-1)?.date, '2026-11-11')
    assert.equal(reading?.daily.at(-1)?.tokens, 3)
  })

  it('leaves message and session counts unknown when the file lists no activity', () => {
    const reading = claudeUsageFromStats(
      JSON.stringify({ dailyModelTokens: [{ date: '2026-11-11', tokensByModel: { a: 3 } }] }),
      now,
    )
    assert.deepEqual(reading?.daily.at(-1), {
      date: '2026-11-11',
      tokens: 3,
      messages: null,
      sessions: null,
    })
  })

  it('steps across a month and a clock change without skipping or repeating a day', () => {
    const reading = claudeUsageFromStats(
      JSON.stringify({ dailyModelTokens: [{ date: '2026-03-10', tokensByModel: { a: 1 } }] }),
      new Date(2026, 2, 10, 12),
    )
    const dates = reading?.daily.map((day) => day.date) ?? []
    assert.equal(dates[0], '2026-02-25')
    assert.equal(dates.at(-1), '2026-03-10')
    assert.equal(new Set(dates).size, 14)
  })

  it('skips malformed entries and fields instead of throwing', () => {
    const reading = claudeUsageFromStats(
      JSON.stringify({
        modelUsage: { ok: { inputTokens: 5, outputTokens: -3, cacheReadInputTokens: 'many' } },
        dailyModelTokens: [
          null,
          { date: 'yesterday', tokensByModel: { a: 9 } },
          { date: '2026-02-31', tokensByModel: { a: 9 } },
          { date: '2026-11-10', tokensByModel: 'none' },
          { date: '2026-11-11', tokensByModel: { a: 4, b: 'x', c: -2, d: null } },
        ],
        dailyActivity: 'none',
      }),
      now,
    )
    assert.deepEqual(reading?.models, [
      { model: 'ok', inputTokens: 5, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
    ])
    assert.equal(reading?.daily.at(-1)?.tokens, 4)
    assert.equal(
      reading?.daily.reduce((sum, day) => sum + day.tokens, 0),
      4,
    )
  })

  it('is null when there is nothing to show', () => {
    assert.equal(claudeUsageFromStats('', now), null)
    assert.equal(claudeUsageFromStats('not json', now), null)
    assert.equal(claudeUsageFromStats('[]', now), null)
    assert.equal(claudeUsageFromStats('{"version":5}', now), null)
    assert.equal(claudeUsageFromStats('{"modelUsage":{},"dailyModelTokens":[]}', now), null)
  })
})

describe('cursorActivityFromRows', () => {
  const now = new Date(2026, 10, 11, 15, 30)
  const group = (day: string, model: string | null, source: string, lines: number) => ({
    day,
    model,
    source,
    lines,
  })

  it('counts the agent and Tab lines by model and by day, and leaves the person’s own out', () => {
    const activity = cursorActivityFromRows(
      [
        group('2026-11-11', 'claude-opus-5-5', 'composer', 300),
        group('2026-11-10', 'claude-opus-5-5', 'composer', 100),
        group('2026-11-11', null, 'tab', 50),
        group('2026-11-11', null, 'human', 999),
      ],
      [],
      now,
    )
    assert.deepEqual(activity?.models, [
      { model: 'claude-opus-5-5', lines: 400 },
      { model: 'Tab', lines: 50 },
    ])
    assert.equal(activity?.daily.length, 14)
    assert.deepEqual(activity?.daily.at(-1), { date: '2026-11-11', lines: 350 })
    assert.deepEqual(activity?.daily.at(-2), { date: '2026-11-10', lines: 100 })
    assert.equal(activity?.daily[0]?.date, '2026-10-29')
    assert.equal(activity?.commitShare, null)
  })

  it('works out the AI share of the scored commits, clamping a row that claims too much', () => {
    const activity = cursorActivityFromRows(
      [group('2026-11-11', 'gpt', 'composer', 1)],
      [
        { linesAdded: 100, composerLinesAdded: 60, tabLinesAdded: 10 },
        { linesAdded: 50, composerLinesAdded: 80, tabLinesAdded: 0 },
        { linesAdded: 0, composerLinesAdded: 0, tabLinesAdded: 0 },
      ],
      now,
    )
    assert.deepEqual(activity?.commitShare, { percent: 80, commits: 2 })
  })

  it('reads nothing from rows that hold no AI lines or are malformed', () => {
    assert.equal(cursorActivityFromRows([], [], now), null)
    assert.equal(
      cursorActivityFromRows(
        [
          group('2026-11-11', null, 'human', 10),
          { day: 'yesterday', model: 'x', source: 'composer', lines: 5 },
          { day: '2026-11-11', model: 'x', source: 'composer', lines: 'many' },
        ],
        [],
        now,
      ),
      null,
    )
  })
})

describe('cursorTokensFromLedger', () => {
  const now = new Date(2026, 10, 15, 12)
  const at = (daysAgo: number) => now.getTime() - daysAgo * 24 * 60 * 60 * 1000
  const line = (entry: Record<string, unknown>) => JSON.stringify(entry)

  it('totals Cursor runs by model, largest first, and by day over the last two weeks', () => {
    const text = [
      line({ at: at(0), provider: 'cursor', model: 'gpt-5', inputTokens: 100, outputTokens: 10 }),
      line({ at: at(0), provider: 'cursor', model: 'gpt-5', inputTokens: 50, cacheReadTokens: 40 }),
      line({ at: at(2), provider: 'cursor', model: 'auto', inputTokens: 30 }),
      line({ at: at(1), provider: 'claude', model: 'sonnet', inputTokens: 999 }),
      line({ at: at(40), provider: 'cursor', model: 'old', inputTokens: 999 }),
      'not json',
      '{"at":',
    ].join('\n')
    const reading = cursorTokensFromLedger(text, now)
    assert.deepEqual(
      reading?.models.map((model) => [model.model, model.inputTokens, model.cacheReadTokens]),
      [
        ['gpt-5', 150, 40],
        ['auto', 30, 0],
      ],
    )
    assert.equal(reading?.daily.length, 14)
    assert.deepEqual(reading?.daily.at(-1), {
      date: '2026-11-15',
      tokens: 200,
      messages: null,
      sessions: 2,
    })
    assert.equal(reading?.daily.at(-3)?.tokens, 30)
  })

  it('is null when no Cursor run spent anything this month', () => {
    assert.equal(cursorTokensFromLedger('', now), null)
    assert.equal(
      cursorTokensFromLedger(line({ at: at(1), provider: 'cursor', model: 'x' }), now),
      null,
    )
  })
})
