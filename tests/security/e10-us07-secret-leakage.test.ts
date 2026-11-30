import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { redactStructuredValue, redactText } from '../../server/shared/redact.ts'
import { redactDatabaseError } from '../../server/api/services/databaseErrors.ts'
import { GitCommandError, GitWorkspace } from '../../server/worker/git.ts'
import { createMemoryRunApiStore } from '../../server/api/services/runStore.ts'
import { buildPrBody } from '../../server/agent/pr.ts'
import { parseFailure } from '../../server/agent/triage.ts'

describe('E10 US-07 — Secret leakage prevention across logs, errors, git, triage, PRs & telemetry', () => {
  it('masks URL credentials, Postgres URIs, GitHub/OpenAI/Slack/npm/AWS tokens & env keys while preserving line count', () => {
    const ghsToken = ['ghs', 'supersecret123456'].join('_')
    const slackToken = ['xoxb', '123456789012', '1234567890123', 'secretTokenVal'].join('-')
    const npmToken = ['npm', '1234567890abcdefg'].join('_')
    const awsKey = ['AKIA', 'IOSFODNN7EXAMPLE'].join('')
    const sample = [
      `fetch https://x-access-token:${ghsToken}@github.com/acme/repo.git failed`,
      'db: postgres://admin:dbSecretPass99@db.example.com:5432/adamant',
      'env OPENROUTER_API_KEY=sk-or-v1-1234567890abcdef',
      'env GITHUB_WEBHOOK_SECRET=whsec_verysecretvalue',
      `slack ${slackToken} ${npmToken} ${awsKey}`,
      '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEAtest\n-----END RSA PRIVATE KEY-----',
    ].join('\n')

    const redacted = redactText(sample, ['custom-runtime-secret-token'])
    assert.equal(redacted.split('\n').length, sample.split('\n').length)
    for (const leaked of [
      ghsToken,
      'dbSecretPass99',
      'sk-or-v1-1234567890abcdef',
      'whsec_verysecretvalue',
      slackToken,
      npmToken,
      awsKey,
      'MIIEowIBAAKCAQEAtest',
    ]) {
      assert.equal(redacted.includes(leaked), false, `Expected ${leaked} to be redacted`)
    }
    // Non-credentialed askpass placeholder remains intact.
    assert.equal(
      redactText('https://x-access-token@github.com/acme/eval.git'),
      'https://x-access-token@github.com/acme/eval.git',
    )
  })

  it('scrubs active git askpass token & secret patterns from GitCommandError outputs', async () => {
    const activeToken = 'custom_non_prefix_installation_secret_value'
    const ws = new GitWorkspace({
      runId: 'run-secret-1',
      dir: '/tmp/ws-secret',
      owner: 'acme',
      name: 'eval',
      token: async () => activeToken,
      exec: async () => ({
        code: 128,
        stdout: '',
        stderr: `fatal: remote echoed ${activeToken} and https://u:pass123@github.com/a/b.git and Bearer abcdefghijklmno`,
      }),
    })

    await assert.rejects(
      () => ws.fetchSha('a'.repeat(40)),
      (err: unknown) => {
        assert.ok(err instanceof GitCommandError)
        assert.equal(err.message.includes(activeToken), false)
        assert.equal(err.message.includes('pass123'), false)
        assert.equal(err.message.includes('abcdefghijklmno'), false)
        return true
      },
    )
  })

  it('redacts ingested audit event payloads and database/PR/triage surfaces at read time', async () => {
    const structured = redactStructuredValue({
      nested: {
        cmd: 'GITHUB_WEBHOOK_SECRET=topsecretvalue',
        uri: 'postgresql://user:secretpw@host/db',
      },
    }) as { nested: { cmd: string; uri: string } }
    assert.equal(structured.nested.cmd.includes('topsecretvalue'), false)
    assert.equal(structured.nested.uri.includes('secretpw'), false)

    const store = createMemoryRunApiStore()
    const userId = '00000000-0000-4000-8000-000000000001'
    const { run } = await store.create({
      repositoryId: '00000000-0000-4000-8000-0000000000a1',
      sourceSha: 'a'.repeat(40),
      idempotencyKey: 'k-redact-1',
      userId,
      execution: 'local',
    })
    await store.ingestEvents(userId, run.id, [
      {
        eventType: 'run.step',
        payload: { note: 'leaked ghp_1234567890abcdefghij in local log' },
      },
    ])
    const detail = await store.detail(userId, run.id)
    assert.ok(detail)
    const serialized = JSON.stringify(detail)
    assert.equal(serialized.includes('ghp_1234567890abcdefghij'), false)

    const triage = parseFailure('AssertionError: sk-proj-secret_value_123456 failed at src/a.ts:3')
    assert.equal(`${triage.firstError ?? ''}${triage.excerpt}`.includes('secret_value'), false)

    const prBody = buildPrBody({
      runId: 'run-redact-1',
      failure: triage,
      diagnostics: 'Fix with Bearer secretTokenValue123456',
      plan: 'Update src/a.ts ghp_1234567890abcdefghij',
      commands: ['pnpm test'],
      attemptNumber: 1,
      repository: { owner: 'acme', name: 'eval', branch: 'main' },
      baseSha: 'a'.repeat(40),
    })
    assert.equal(prBody.includes('secretTokenValue123456'), false)
    assert.equal(prBody.includes('ghp_1234567890abcdefghij'), false)

    const scrubbedDbErr = redactDatabaseError(
      new Error('Failed query with postgres://u:dbPasswordLeak99@h/db'),
    )
    assert.ok(scrubbedDbErr instanceof Error)
    assert.doesNotMatch(scrubbedDbErr.message, /dbPasswordLeak99/)
    assert.doesNotMatch(scrubbedDbErr.stack ?? '', /dbPasswordLeak99/)
  })
})
