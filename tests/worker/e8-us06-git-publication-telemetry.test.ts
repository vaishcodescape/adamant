import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { GitPublicationTelemetrySchema } from '@adamant/contract'
import { extractGitPublicationTelemetry } from '../../server/api/services/run-observability.ts'

describe('E8 US-06 — Git & Publication Telemetry', () => {
  it('captures branch, patch apply, commit, remote reconciliation, and PR creation cleanly', () => {
    const telemetry = extractGitPublicationTelemetry({
      run: { id: 'run-42' },
      patchAttempts: [{ outcome: 'success' }],
      auditEvents: [
        {
          id: 'g1',
          eventType: 'git.operation',
          createdAt: '2026-11-30T18:00:00.000Z',
          payload: { operation: 'checkout', branch: 'adamant/run-42' },
        },
        {
          id: 'g2',
          eventType: 'git.commit_created',
          createdAt: '2026-11-30T18:00:02.000Z',
          payload: { commitSha: 'abcdef1234567890abcdef1234567890abcdef12' },
        },
        {
          id: 'g3',
          eventType: 'git.pushed',
          createdAt: '2026-11-30T18:00:04.000Z',
          payload: {
            headSha: 'abcdef1234567890abcdef1234567890abcdef12',
            reconciled: true,
          },
        },
        {
          id: 'g4',
          eventType: 'run.pr_opened',
          createdAt: '2026-11-30T18:00:06.000Z',
          payload: {
            prNumber: 191,
            prUrl: 'https://github.com/vaishcodescape/adamant/pull/191',
          },
        },
      ],
    })

    assert.equal(telemetry.branch, 'adamant/run-42')
    assert.equal(telemetry.patchApplied, true)
    assert.equal(telemetry.commitCreated, true)
    assert.equal(telemetry.pushedHeadSha, 'abcdef1234567890abcdef1234567890abcdef12')
    assert.equal(telemetry.remoteReconciled, true)
    assert.equal(telemetry.prNumber, 191)
    assert.equal(telemetry.prUrl, 'https://github.com/vaishcodescape/adamant/pull/191')
    assert.deepEqual(telemetry.failures, [])
    assert.ok(telemetry.operations.includes('pr.opened(#191)'))
    GitPublicationTelemetrySchema.parse(telemetry)
  })

  it('records remote divergence and PR publication failures with secret redaction', () => {
    const telemetry = extractGitPublicationTelemetry({
      run: { id: 'run-diverge' },
      auditEvents: [
        {
          id: 'f1',
          eventType: 'git.pushed',
          createdAt: '2026-11-30T18:05:00.000Z',
          payload: { reconciled: true, headSha: '1111222233334444555566667777888899990000' },
        },
        {
          id: 'f2',
          eventType: 'run.remote_branch_divergence_unexplained',
          createdAt: '2026-11-30T18:05:05.000Z',
          payload: { reason: 'Unexpected remote commit with ghs_0123456789abcdef0123456789abcdef' },
        },
        {
          id: 'f3',
          eventType: 'run.publish_failed',
          createdAt: '2026-11-30T18:05:10.000Z',
          payload: { error: 'GitHub API 422 rejected PR using token=gh_install_secret_abc' },
        },
      ],
    })

    assert.equal(telemetry.remoteReconciled, false)
    assert.equal(telemetry.failures.length, 2)
    assert.ok(!(telemetry.failures[0] ?? '').includes('ghs_0123456789abcdef0123456789abcdef'))
    assert.ok(!(telemetry.failures[1] ?? '').includes('gh_install_secret_abc'))
    assert.ok((telemetry.failures[1] ?? '').includes('[redacted]'))
    GitPublicationTelemetrySchema.parse(telemetry)
  })

  it('returns clean neutral defaults when no git or publication activity has happened', () => {
    const empty = extractGitPublicationTelemetry({ auditEvents: [] })
    assert.equal(empty.branch, null)
    assert.equal(empty.patchApplied, false)
    assert.equal(empty.commitCreated, false)
    assert.equal(empty.pushedHeadSha, null)
    assert.equal(empty.remoteReconciled, false)
    assert.equal(empty.prNumber, null)
    assert.equal(empty.prUrl, null)
    assert.deepEqual(empty.operations, [])
    assert.deepEqual(empty.failures, [])
    GitPublicationTelemetrySchema.parse(empty)
  })
})
