import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'
import { installBrowserStubs } from '../../helpers/renderer-env.ts'

installBrowserStubs()
const SRC = '../../../apps/desktop/src/renderer'
const { seedLocalSettings } = await import(`${SRC}/lib/persist/local-settings-storage.ts`)
// Seeded before the store module loads, as main.tsx does. The saved value is deliberately bad.
seedLocalSettings(
  {
    'adamant:usage': JSON.stringify({
      state: { hiddenProviderIds: ['cursor', 'bogus', 7, 'cursor'], activeTab: 'not-a-tab' },
      version: 1,
    }),
  },
  { setLocalSetting: async () => {} },
)
const { formatTokens } = await import(`${SRC}/lib/rate-limits/format-tokens.ts`)
const reading = await import(`${SRC}/lib/rate-limits/usage-reading.ts`)
const { useUsageStore, useUsagePopoverStore } = await import(`${SRC}/stores/usage/usage-store.ts`)

const NOW = new Date(2026, 10, 11, 15, 30).getTime()
const HOUR = 3_600_000

function usage(overrides: Record<string, unknown>) {
  return {
    id: 'codex',
    state: 'ready',
    reason: null,
    windows: [],
    models: [],
    daily: [],
    activity: null,
    capturedAt: NOW - 2 * 60_000,
    ...overrides,
  }
}

const fiveHour = (usedPercent: number, resetsAt: number | null) => ({
  key: 'primary',
  label: '5h limit',
  usedPercent,
  resetsAt,
  durationMinutes: 300,
})

const weekly = (usedPercent: number, resetsAt: number | null) => ({
  key: 'secondary',
  label: 'Weekly limit',
  usedPercent,
  resetsAt,
  durationMinutes: 10080,
})

describe('formatTokens', () => {
  it('keeps small counts whole and shortens the rest to three figures', () => {
    assert.equal(formatTokens(980), '980')
    assert.equal(formatTokens(1_000), '1K')
    assert.equal(formatTokens(1_240), '1.2K')
    assert.equal(formatTokens(12_000), '12K')
    assert.equal(formatTokens(340_000), '340K')
    assert.equal(formatTokens(1_200_000), '1.2M')
    assert.equal(formatTokens(65_874_175), '65.9M')
    assert.equal(formatTokens(2_859_202_693), '2.9B')
  })

  it('never prints a trailing .0 or a four-figure number of a unit', () => {
    assert.equal(formatTokens(2_000_000), '2M')
    assert.equal(formatTokens(99_960), '100K')
    assert.equal(formatTokens(999_950), '1M')
    assert.equal(formatTokens(999.6), '1K')
  })

  it('reads anything that is not a positive count as zero', () => {
    for (const value of [0, -4, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.equal(formatTokens(value), '0')
    }
  })
})

describe('limit windows', () => {
  it('classifies a short window sooner than a long one', () => {
    const [short, long] = reading.usageWindowReadings(
      usage({ windows: [fiveHour(86, NOW + HOUR), weekly(86, NOW + 72 * HOUR)] }),
      NOW,
    )
    assert.equal(short.severity, 'running_low')
    assert.equal(long.severity, 'healthy')
    assert.equal(reading.worstSeverity([short, long]), 'running_low')
  })

  it('reads a window whose reset time has passed as empty, not as its old percentage', () => {
    const [window] = reading.usageWindowReadings(
      usage({ windows: [fiveHour(100, NOW - 2 * HOUR)] }),
      NOW,
    )
    assert.equal(window.rolledOver, true)
    assert.equal(window.usedPercent, 0)
    assert.equal(window.severity, 'healthy')
  })

  it('has no windows, and so no severity, for a provider without a reading', () => {
    const windows = reading.usageWindowReadings(
      usage({ state: 'no-data', windows: [fiveHour(100, null)] }),
      NOW,
    )
    assert.deepEqual(windows, [])
    assert.equal(reading.worstSeverity(windows), null)
  })
})

describe('token readings', () => {
  const day = (date: string, tokens: number) => ({ date, tokens, messages: 3, sessions: 1 })

  it('names the last counted day as today, yesterday or its date', () => {
    const claude = (date: string) =>
      reading.tokenReading(
        usage({ id: 'claude', daily: [day('2026-10-01', 5), day(date, 1_200_000)] }),
        NOW,
      )
    assert.deepEqual(claude('2026-11-11'), { value: '1.2M', qualifier: 'today' })
    assert.deepEqual(claude('2026-11-10'), { value: '1.2M', qualifier: 'yesterday' })
    const dated = claude('2026-10-21')
    assert.equal(dated?.value, '1.2M')
    assert.match(dated?.qualifier ?? '', /21/)
  })

  it('falls back to the all-time total, and to nothing when there are no tokens', () => {
    const model = {
      model: 'm',
      inputTokens: 100,
      outputTokens: 200,
      cacheReadTokens: 300,
      cacheWriteTokens: 400,
    }
    assert.deepEqual(reading.tokenReading(usage({ models: [model] }), NOW), {
      value: '1K',
      qualifier: 'total',
    })
    assert.equal(reading.tokenReading(usage({}), NOW), null)
  })
})

describe('what a segment says', () => {
  it('words each window, naming them when there is more than one', () => {
    const tooltip = reading.usageSegmentTooltip(
      usage({ windows: [fiveHour(47, NOW + 4 * HOUR + 7 * 60_000), weekly(32, NOW + 96 * HOUR)] }),
      NOW,
    )
    assert.equal(
      tooltip,
      'Codex · 5h limit · 47% used · resets in 4h 7m; Weekly limit · 32% used · resets in 4d',
    )
  })

  it('says when a window reset instead of counting down to a time that has passed', () => {
    const tooltip = reading.usageSegmentTooltip(
      usage({ windows: [fiveHour(97, NOW - 2 * HOUR)] }),
      NOW,
    )
    assert.equal(tooltip, 'Codex · reset 2h ago')
  })

  it('gives the reason when there is no reading', () => {
    const reason = 'Cursor keeps usage on its servers. There is no local reading.'
    assert.equal(
      reading.usageSegmentTooltip(usage({ id: 'cursor', state: 'unavailable', reason }), NOW),
      `Cursor · ${reason}`,
    )
    assert.equal(
      reading.usageReason(usage({ id: 'claude', state: 'not-installed', reason: null })),
      'Install the claude CLI to see its usage here.',
    )
  })

  it('reads Cursor as the lines its AI wrote today and its share of recent commits', () => {
    const activity = {
      models: [{ model: 'claude-opus-5-5', lines: 1200 }],
      daily: [
        { date: '2026-11-10', lines: 40 },
        { date: '2026-11-11', lines: 1200 },
      ],
      commitShare: { percent: 61.5, commits: 40 },
    }
    assert.equal(
      reading.usageSegmentTooltip(usage({ id: 'cursor', activity }), NOW),
      'Cursor · 1.2K AI lines today · 61.5% of recent commits',
    )
    assert.equal(
      reading.usageTriggerName([usage({ id: 'cursor', activity })], NOW),
      'Usage: Cursor 1.2K AI lines today',
    )
  })

  it('puts one reading per provider in the trigger name, the tightest window first', () => {
    const name = reading.usageTriggerName(
      [
        usage({
          id: 'claude',
          daily: [{ date: '2026-11-11', tokens: 980, messages: 1, sessions: 1 }],
        }),
        usage({ windows: [fiveHour(12, null), weekly(64, null)] }),
        usage({ id: 'cursor', state: 'unavailable', reason: 'none' }),
      ],
      NOW,
    )
    assert.equal(name, 'Usage: Claude 980 tokens today, Codex 64% used')
    assert.equal(reading.usageTriggerName([], NOW), 'Usage')
  })

  it('leaves hidden providers out of the bar in the order main sent the rest', () => {
    const all = [usage({ id: 'claude' }), usage({ id: 'codex' }), usage({ id: 'cursor' })]
    assert.deepEqual(
      reading.shownUsages(all, ['codex']).map((entry: { id: string }) => entry.id),
      ['claude', 'cursor'],
    )
  })
})

describe('usage store', () => {
  it('keeps only known providers and tabs from a saved value', () => {
    assert.deepEqual(useUsageStore.getState().hiddenProviderIds, ['cursor'])
    assert.equal(useUsageStore.getState().activeTab, 'overview')
  })

  it('hides and shows a provider, in provider order whatever the order of clicks', () => {
    const { setProviderHidden } = useUsageStore.getState()
    setProviderHidden('cursor', false)
    setProviderHidden('codex', true)
    setProviderHidden('claude', true)
    setProviderHidden('claude', true)
    assert.deepEqual(useUsageStore.getState().hiddenProviderIds, ['claude', 'codex'])
    setProviderHidden('claude', false)
    assert.deepEqual(useUsageStore.getState().hiddenProviderIds, ['codex'])
  })
})

describe('usage popover open state', () => {
  const state = () => useUsagePopoverStore.getState()
  const first = (anchors: readonly string[]) => anchors[0] ?? null

  beforeEach(() => useUsagePopoverStore.setState({ anchors: [], openAnchor: null }))

  it('opens on the trigger the caller picks, and the same key closes it', () => {
    state().registerAnchor('status-bar')
    state().registerAnchor('header')
    state().toggle((anchors: readonly string[]) => anchors[1] ?? null)
    assert.equal(state().openAnchor, 'header')
    state().toggle(first)
    assert.equal(state().openAnchor, null)
  })

  it('stays closed when no trigger is mounted', () => {
    state().toggle(first)
    assert.equal(state().openAnchor, null)
  })

  it('shows one panel at a time, and only its own trigger can close it', () => {
    state().registerAnchor('status-bar')
    state().registerAnchor('header')
    state().setOpen('status-bar', true)
    state().setOpen('header', false)
    assert.equal(state().openAnchor, 'status-bar')
    state().setOpen('header', true)
    assert.equal(state().openAnchor, 'header')
  })

  it('closes when the trigger it is anchored to unmounts', () => {
    state().registerAnchor('status-bar')
    state().registerAnchor('header')
    state().setOpen('header', true)
    state().unregisterAnchor('status-bar')
    assert.equal(state().openAnchor, 'header')
    state().unregisterAnchor('header')
    assert.equal(state().openAnchor, null)
    assert.deepEqual(state().anchors, [])
  })
})
