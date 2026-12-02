import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  describeUnavailableReason,
  healChoices,
  withCliProviders,
} from '../../packages/contract/src/heal-settings.ts'
import { readHealCatalog } from '../../server/agent/heal-models.ts'
import {
  redactSessionText,
  SessionTextRedactor,
} from '../../server/orchestrator/session-redactor.ts'
import {
  pathInsideFolder,
  publishesChange,
  workspaceEditDecision,
} from '../../server/orchestrator/workspace-edit-policy.ts'
import { enqueueSecurityScan, requestRepositoryScan } from '../../server/security/enqueue.ts'
import { markRepositoryScan, scanIsFresh } from '../../server/security/scan-status.ts'
import { redactText } from '../../server/shared/redact.ts'
import { type Db } from '../../server/db/client.ts'

describe('heal-settings contract helpers', () => {
  it('picks primary provider from available, deduplicates fallbacks, and falls back to codex', () => {
    const autoPicked = healChoices(
      {
        fallbacks: [
          { provider: 'claude', model: 'claude-sonnet-5-5' },
          { provider: 'claude', model: 'claude-sonnet-5-5' },
          { provider: 'codex' },
        ],
      },
      (p) => p === 'claude',
    )
    assert.deepEqual(autoPicked, [
      { provider: 'claude' },
      { provider: 'claude', model: 'claude-sonnet-5-5' },
      { provider: 'codex' },
    ])

    const noneAvailable = healChoices({}, () => false)
    assert.deepEqual(noneAvailable, [{ provider: 'codex' }])

    const explicit = healChoices({
      provider: 'cursor',
      model: 'gpt-5',
      effort: 'high',
      fallbacks: [{ provider: 'cursor', model: 'gpt-5' }],
    })
    assert.deepEqual(explicit, [{ provider: 'cursor', model: 'gpt-5', effort: 'high' }])
    assert.deepEqual(healChoices({ provider: 'claude', model: 'gpt-6.2-sol', effort: 'high' }), [
      { provider: 'claude', effort: 'high' },
    ])
    assert.deepEqual(healChoices({ provider: 'codex', model: 'opus' }), [{ provider: 'codex' }])
    assert.deepEqual(healChoices({ provider: 'cursor', model: 'auto' }), [{ provider: 'cursor' }])
  })

  it('keeps the saved provider first and adds Claude Code, Codex, and Cursor', () => {
    assert.deepEqual(withCliProviders([{ provider: 'claude', model: 'claude-opus-5-5' }]), [
      { provider: 'claude', model: 'claude-opus-5-5' },
      { provider: 'codex' },
      { provider: 'cursor' },
    ])
    assert.deepEqual(
      withCliProviders([{ provider: 'cursor' }, { provider: 'codex', model: 'gpt-5.4' }]),
      [{ provider: 'cursor' }, { provider: 'codex', model: 'gpt-5.4' }, { provider: 'claude' }],
    )
    assert.deepEqual(withCliProviders([{ provider: 'openrouter', model: 'anthropic/claude' }]), [
      { provider: 'openrouter', model: 'anthropic/claude' },
      { provider: 'codex' },
      { provider: 'claude' },
      { provider: 'cursor' },
    ])
  })

  it('describes all unavailability reasonCode branches', () => {
    assert.equal(describeUnavailableReason(undefined, 'codex'), 'Not available')
    assert.equal(
      describeUnavailableReason({ reasonCode: 'signed_out' }, 'codex'),
      'Sign in with the Codex CLI',
    )
    assert.equal(
      describeUnavailableReason({ reasonCode: 'subscription_expired' }, 'claude'),
      'Subscription expired',
    )
    assert.equal(
      describeUnavailableReason({ reasonCode: 'not_installed', reason: 'Install codex' }, 'codex'),
      'Install codex',
    )
    assert.equal(
      describeUnavailableReason({ reasonCode: 'not_installed' }, 'codex'),
      'CLI not installed',
    )
    assert.equal(
      describeUnavailableReason({ reasonCode: 'worker_unconfigured' }, 'codex'),
      'Worker has no provider configured',
    )
    assert.equal(
      describeUnavailableReason({ reasonCode: 'invalid_key' }, 'openrouter'),
      'Invalid API key',
    )
    assert.equal(describeUnavailableReason({ reasonCode: 'rate_limited' }, 'codex'), 'Rate limited')
    assert.equal(describeUnavailableReason({ reason: 'Custom msg' }, 'codex'), 'Custom msg')
    assert.equal(describeUnavailableReason({}, 'codex'), 'Not available')
  })
})

describe('readHealCatalog white-box coverage', () => {
  it('merges limits, handles failing limit store, and reports unavailable providers', async () => {
    const until = new Date('2026-12-01T00:00:00.000Z')
    const catalog = await readHealCatalog(
      { OPENAI_API_KEY: 'sk-test' },
      {
        find: () => null,
        limits: {
          active: async () => new Map([['claude', until]]),
          record: async () => {},
        },
        runner: async () => ({ ok: false, stdout: '', stderr: '', code: 1, timedOut: false }),
      },
    )
    const codex = catalog.find((c) => c.provider === 'codex')
    const claude = catalog.find((c) => c.provider === 'claude')
    assert.equal(codex?.available, true)
    assert.equal(codex?.transport, 'api')
    assert.equal(claude?.available, false)
    assert.equal(claude?.reasonCode, 'rate_limited')
    assert.equal(claude?.limitedUntil, until.toISOString())

    const resilient = await readHealCatalog(
      {},
      {
        find: () => null,
        limits: {
          active: async () => {
            throw new Error('db down')
          },
          record: async () => {},
        },
      },
    )
    assert.equal(resilient.length, 4)
  })
})

describe('SessionTextRedactor streaming boundary masking', () => {
  it('masks secrets split across arbitrary delta chunk boundaries', () => {
    const redactor = new SessionTextRedactor()
    const secret = 'prefix sk-proj-AbCdEf1234567890GhIj suffix'
    let out = ''
    for (let i = 0; i < secret.length; i += 3) {
      out += redactor.push(secret.slice(i, i + 3))
    }
    out += redactor.push('', true)
    assert.ok(!out.includes('sk-proj-AbCdEf'))
    assert.ok(out.includes('[redacted]'))
  })

  it('holds and masks split Bearer tokens and PEM private keys including unterminated PEMs', () => {
    const redactor = new SessionTextRedactor()
    const pem =
      'head -----BEGIN RSA PRIVATE KEY-----\nSECRETKEYDATA\n-----END RSA PRIVATE KEY----- tail'
    let out = ''
    for (let i = 0; i < pem.length; i += 4) {
      out += redactor.push(pem.slice(i, i + 4))
    }
    out += redactor.push('', true)
    assert.ok(!out.includes('SECRETKEYDATA'))
    assert.ok(out.includes('head '))
    assert.ok(out.includes(' tail'))

    const bearerRedactor = new SessionTextRedactor()
    const b1 = bearerRedactor.push('Auth: Bearer ')
    const b2 = bearerRedactor.push('tok_1234567890abcd\n', false)
    assert.ok(!(b1 + b2).includes('tok_1234567890abcd'))

    assert.ok(!redactSessionText('-----BEGIN PRIVATE KEY-----\nABC').includes('ABC'))
    assert.throws(() => new SessionTextRedactor().push('a'.repeat(64_001)), /exceeds limit/)
  })
})

describe('workspace-edit-policy white-box decision coverage', () => {
  it('enforces path containment, publication bans, and mode decisions', () => {
    const folder = '/repo'
    assert.equal(pathInsideFolder(folder, 'src/a.ts'), true)
    assert.equal(pathInsideFolder(folder, '.'), true)
    assert.equal(pathInsideFolder(folder, '../secret'), false)
    assert.equal(pathInsideFolder(folder, 'src/a.ts\0.png'), false)

    assert.equal(publishesChange('git push origin feat'), true)
    assert.equal(publishesChange('git   push origin feat'), true)
    assert.equal(publishesChange('GIT MERGE main'), true)
    assert.equal(publishesChange('git\tmerge main'), true)
    assert.equal(publishesChange('gh pr create'), true)
    assert.equal(publishesChange('gh   pr merge'), true)
    assert.equal(publishesChange('pnpm test'), false)

    // Mixed valid + escaping path array kills .every() mutant
    assert.equal(
      workspaceEditDecision({
        access: 'full_access',
        kind: 'file-change',
        folder,
        cwd: folder,
        paths: ['src/ok.ts', '../outside.ts'],
      }),
      'deny',
    )

    // Empty cwd defaults to '.' safely
    assert.equal(
      workspaceEditDecision({
        access: 'auto_accept_edits',
        kind: 'file-change',
        folder,
        cwd: '',
        paths: ['src/ok.ts'],
      }),
      'allow',
    )

    // Negative & length-boundary secret redaction assertions to kill regex mutants
    assert.equal(
      redactText('ghp_short sk-short github_pat_short Bearer tiny'),
      'ghp_short sk-short github_pat_short Bearer tiny',
    )
    assert.equal(redactText('ghp_1234567890abcdef'), '[redacted]')
    assert.equal(redactText('github_pat_1234567890abcdefghij'), '[redacted]')
    assert.equal(redactText('sk-1234567890abcdef'), '[redacted]')
    assert.equal(redactText('Bearer   valid_long_token_123'), '[redacted]')

    assert.equal(
      workspaceEditDecision({
        access: 'full_access',
        kind: 'file-change',
        folder,
        cwd: '../outside',
        paths: ['a.ts'],
      }),
      'deny',
    )
    assert.equal(
      workspaceEditDecision({
        access: 'full_access',
        kind: 'file-change',
        folder,
        cwd: folder,
        paths: [],
      }),
      'deny',
    )
    assert.equal(
      workspaceEditDecision({
        access: 'supervised',
        kind: 'file-change',
        folder,
        cwd: folder,
        paths: ['src/app.ts'],
      }),
      'ask',
    )
    assert.equal(
      workspaceEditDecision({
        access: 'auto_accept_edits',
        kind: 'file-change',
        folder,
        cwd: folder,
        paths: ['src/app.ts'],
      }),
      'allow',
    )
    assert.equal(
      workspaceEditDecision({
        access: 'auto_accept_edits',
        kind: 'command',
        folder,
        cwd: folder,
        command: 'pnpm test',
        paths: [],
      }),
      'deny',
    )
    assert.equal(
      workspaceEditDecision({
        access: 'full_access',
        kind: 'command',
        folder,
        cwd: folder,
        command: '   ',
        paths: [],
      }),
      'deny',
    )
    assert.equal(
      workspaceEditDecision({
        access: 'full_access',
        kind: 'command',
        folder,
        cwd: folder,
        command: 'git push',
        paths: [],
      }),
      'deny',
    )
    assert.equal(
      workspaceEditDecision({
        access: 'full_access',
        kind: 'command',
        folder,
        cwd: folder,
        command: 'pnpm test',
        paths: [],
      }),
      'allow',
    )
  })
})

describe('security scan-status and enqueue helpers', () => {
  it('evaluates scanIsFresh across every status and age boundary', () => {
    const now = 10_000
    assert.equal(scanIsFresh(undefined, now, 1000), false)
    assert.equal(scanIsFresh({ status: 'queued', finishedAt: null }, now, 1000), true)
    assert.equal(scanIsFresh({ status: 'running', finishedAt: null }, now, 1000), true)
    assert.equal(scanIsFresh({ status: 'skipped', finishedAt: new Date(9500) }, now, 1000), false)
    assert.equal(scanIsFresh({ status: 'complete', finishedAt: null }, now, 1000), false)
    assert.equal(scanIsFresh({ status: 'complete', finishedAt: new Date(9001) }, now, 1000), true)
    assert.equal(scanIsFresh({ status: 'complete', finishedAt: new Date(9000) }, now, 1000), false)
    assert.equal(scanIsFresh({ status: 'incomplete', finishedAt: new Date(9500) }, now, 1000), true)
  })

  it('retries an incomplete scan within minutes, not after the whole stale window', () => {
    const day = 24 * 60 * 60 * 1000
    const finished = new Date(1_000_000)
    const at = (minutes: number) => finished.getTime() + minutes * 60_000
    assert.equal(scanIsFresh({ status: 'incomplete', finishedAt: finished }, at(5), day), true)
    assert.equal(scanIsFresh({ status: 'incomplete', finishedAt: finished }, at(11), day), false)
    // A complete scan still stands for the whole window.
    assert.equal(scanIsFresh({ status: 'complete', finishedAt: finished }, at(11), day), true)
  })

  it('executes markRepositoryScan and enqueueSecurityScan SQL statements', async () => {
    const queries: unknown[] = []
    const fakeDb = {
      execute: async (q: unknown) => {
        queries.push(q)
      },
      insert: () => ({
        values: (vals: unknown) => ({
          onConflictDoUpdate: async (cfg: unknown) => {
            queries.push({ vals, cfg })
          },
        }),
      }),
    } as unknown as Db

    await enqueueSecurityScan(fakeDb, 'repo-1')
    await markRepositoryScan(fakeDb, { repositoryId: 'repo-1', status: 'running' })
    await markRepositoryScan(fakeDb, {
      repositoryId: 'repo-1',
      status: 'complete',
      scannedSha: 'a'.repeat(40),
    })
    assert.equal(queries.length, 3)
  })

  it('shows a requested scan as queued, keeping its commit, before it queues the job', async () => {
    const order: string[] = []
    let marked: Record<string, unknown> | undefined
    const fakeDb = {
      select: () => ({
        from: () => ({
          where: () => ({ limit: async () => [{ scannedSha: 'b'.repeat(40) }] }),
        }),
      }),
      insert: () => ({
        values: (vals: Record<string, unknown>) => ({
          onConflictDoUpdate: async () => {
            marked = vals
            order.push('marked queued')
          },
        }),
      }),
      execute: async () => void order.push('job queued'),
    } as unknown as Db

    await requestRepositoryScan(fakeDb, 'repo-1')

    assert.deepEqual(order, ['marked queued', 'job queued'])
    assert.equal(marked?.status, 'queued')
    assert.equal(marked?.scannedSha, 'b'.repeat(40))
  })
})
