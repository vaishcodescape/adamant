import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  claudeWindowsFromUsageText,
  codexLimitsFromRateLimits,
  parseResetText,
  planName,
} from '../../apps/desktop/src/main/provider-usage.mts'

// What `claude -p /usage` printed on this machine on 2026-11-13 (Claude Code 2.1.311).
const CLAUDE_USAGE = `You are currently using your subscription to power your Claude Code usage

Current session: 42% used · resets Nov 13 at 5:09am (Asia/Calcutta)
Current week (all models): 46% used · resets Nov 17 at 6:29am (Asia/Calcutta)
Current week (Fable): 0% used · resets Nov 17 at 6:30am (Asia/Calcutta)

What's contributing to your limits usage?
Last 24h · 2172 requests · 41 sessions
  85%  Start fresh when you switch tasks · run /clear`

// 2026-11-13T00:00:00+05:30
const NOW = Date.UTC(2026, 10, 12, 18, 30)

describe('live limits: Claude Code /usage', () => {
  it('reads the session, the week and a model’s own week, with their resets', () => {
    const windows = claudeWindowsFromUsageText(CLAUDE_USAGE, NOW, 'UTC')
    assert.deepEqual(
      windows.map((window) => [
        window.key,
        window.label,
        window.usedPercent,
        window.durationMinutes,
      ]),
      [
        ['session', '5h limit', 42, 300],
        ['weekly', 'Weekly limit', 46, 10080],
        ['weekly-fable', 'Weekly · Fable', 0, 10080],
      ],
    )
    // 5:09am in Kolkata (UTC+5:30) is 23:39 UTC the day before.
    assert.equal(windows[0]?.resetsAt, Date.UTC(2026, 10, 12, 23, 39))
    assert.equal(windows[1]?.resetsAt, Date.UTC(2026, 10, 17, 0, 59))
  })

  it('ignores the contribution breakdown and anything it does not recognise', () => {
    assert.deepEqual(claudeWindowsFromUsageText('Last 24h · 85% used', NOW, 'UTC'), [])
    assert.deepEqual(claudeWindowsFromUsageText('', NOW, 'UTC'), [])
  })

  it('reads a reset with no date as the next time it comes round, and rolls a year over', () => {
    assert.equal(parseResetText('5:09am (UTC)', NOW, 'UTC'), Date.UTC(2026, 10, 13, 5, 9))
    const lateDecember = Date.UTC(2026, 11, 30, 12)
    assert.equal(parseResetText('Jan 2 at 9am (UTC)', lateDecember, 'UTC'), Date.UTC(2027, 0, 2, 9))
    assert.equal(parseResetText('next Tuesday', NOW, 'UTC'), null)
    assert.equal(parseResetText('5:09am (Not/AZone)', NOW, 'UTC'), null)
  })
})

describe('live limits: Codex app-server', () => {
  // `account/rateLimits/read` as codex-cli 0.167 answered it, account id removed.
  const RESULT = {
    ordinaryUsageAllowed: true,
    rateLimits: {
      limitId: 'codex',
      limitName: null,
      primary: { usedPercent: 1, windowDurationMins: 300, resetsAt: 1794527806 },
      secondary: { usedPercent: 11, windowDurationMins: 10080, resetsAt: 1795096143 },
      credits: { hasCredits: false, unlimited: false, balance: '0' },
      planType: 'plus',
      rateLimitReachedType: null,
    },
    rateLimitsByLimitId: {
      codex: { limitId: 'codex', primary: { usedPercent: 1, windowDurationMins: 300 } },
      'gpt-6-pro': {
        limitId: 'gpt-6-pro',
        limitName: 'GPT-6 Pro',
        primary: { usedPercent: 30, windowDurationMins: 10080, resetsAt: 1795096143 },
        secondary: null,
      },
    },
  }

  it('reads the 5-hour and weekly windows, the plan, and a separately limited model', () => {
    const limits = codexLimitsFromRateLimits(RESULT)
    assert.equal(limits?.plan, 'Plus')
    assert.deepEqual(
      limits?.windows.map((window) => [
        window.key,
        window.label,
        window.usedPercent,
        window.resetsAt,
      ]),
      [
        ['primary', '5h limit', 1, 1794527806000],
        ['secondary', 'Weekly limit', 11, 1795096143000],
        ['gpt-6-pro-primary', 'Weekly limit · GPT-6 Pro', 30, 1795096143000],
      ],
    )
  })

  it('answers null for a reply without limits', () => {
    assert.equal(codexLimitsFromRateLimits({}), null)
    assert.equal(codexLimitsFromRateLimits(null), null)
  })

  it('names plans the way people read them', () => {
    assert.equal(planName('max_20x'), 'Max 20x')
    assert.equal(planName('pro'), 'Pro')
    assert.equal(planName(''), null)
    assert.equal(planName(42), null)
  })
})
