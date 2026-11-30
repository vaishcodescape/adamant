import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { RunUsageSummarySchema } from '@adamant/contract'
import { buildModelTelemetry } from '../../server/api/services/run-observability.ts'

describe('E8 US-05 — Model Telemetry & Pricing Honesty', () => {
  it('aggregates model tokens, duration, requests, retries, and provider failure classes while preserving unavailable cost', () => {
    const result = buildModelTelemetry({
      runId: 'run-us05-1',
      auditEvents: [
        {
          id: 'm1',
          eventType: 'run.provider_limited',
          createdAt: '2026-11-30T17:00:00.000Z',
          payload: {
            provider: 'openai',
            quota: false,
            reason: '429 rate limit with sk-proj-0123456789abcdef01234',
          },
        },
        {
          id: 'm2',
          eventType: 'run.provider_switched',
          createdAt: '2026-11-30T17:00:01.000Z',
          payload: { from: 'openai', to: 'anthropic', model: 'claude-3-7-sonnet' },
        },
        {
          id: 'm3',
          eventType: 'agent.run',
          createdAt: '2026-11-30T17:00:08.000Z',
          payload: {
            step: 'repair',
            provider: 'anthropic',
            transport: 'api',
            model: 'claude-3-7-sonnet',
            durationMs: 4100,
            requests: 2,
            prompt: 'SECRET_SOURCE_SHOULD_NOT_APPEAR',
            usage: { input: 2000, cached: 400, output: 350, reasoning: 50 },
          },
        },
      ],
    })

    assert.ok(result.usage)
    RunUsageSummarySchema.parse(result.usage)
    assert.equal(result.usage.models[0]?.model, 'claude-3-7-sonnet')
    assert.equal(result.usage.totals.durationMs, 4100)
    assert.equal(result.usage.totals.inputTokens, 2000)
    assert.equal(result.usage.totals.outputTokens, 350)
    assert.equal(result.usage.cost.status, 'unavailable')
    assert.equal(result.usage.cost.amountUsd, null)
    assert.equal(result.modelRetries, 2)
    assert.equal(result.modelFailureClass, 'rate_limited')

    const serialized = JSON.stringify(result)
    assert.ok(!serialized.includes('sk-proj-0123456789abcdef01234'))
    assert.ok(!serialized.includes('SECRET_SOURCE_SHOULD_NOT_APPEAR'))
  })

  it('classifies quota exhaustion and model failures without leaking credentials or prompt bodies', () => {
    const quotaResult = buildModelTelemetry({
      auditEvents: [
        {
          id: 'q1',
          eventType: 'run.provider_limited',
          createdAt: '2026-11-30T17:10:00.000Z',
          payload: { provider: 'anthropic', quota: true },
        },
        {
          id: 'q2',
          eventType: 'agent.failed',
          createdAt: '2026-11-30T17:10:02.000Z',
          payload: {
            reason: 'Insufficient credit quota for billing account ghp_1234567890abcdef12345678',
          },
        },
      ],
    })

    assert.deepEqual(quotaResult.usage.models, [])
    assert.equal(quotaResult.usage.cost.status, 'unavailable')
    assert.equal(quotaResult.usage.cost.amountUsd, null)
    assert.equal(quotaResult.modelRetries, 1)
    assert.equal(quotaResult.modelFailureClass, 'quota_exceeded')
  })

  it('reports zero retries and null failure class when no model telemetry exists', () => {
    const empty = buildModelTelemetry({ auditEvents: [] })
    RunUsageSummarySchema.parse(empty.usage)
    assert.deepEqual(empty.usage.models, [])
    assert.equal(empty.usage.totals.requests, 0)
    assert.equal(empty.usage.cost.status, 'unavailable')
    assert.equal(empty.modelRetries, 0)
    assert.equal(empty.modelFailureClass, null)
  })
})
