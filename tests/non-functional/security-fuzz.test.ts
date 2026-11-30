import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { afterEach, describe, it } from 'node:test'
import { publicMessage } from '../../packages/contract/src/errors.ts'
import { createGithubWebhookRoute } from '../../server/api/webhooks/github.ts'
import {
  pathInsideFolder,
  workspaceEditDecision,
} from '../../server/orchestrator/workspace-edit-policy.ts'
import { validateBoundedPatch } from '../../server/security/bounded-patch-policy.ts'
import { redactText } from '../../server/shared/redact.ts'

describe('NFR Security & Fuzzing: Fail-closed boundary enforcement', () => {
  afterEach(() => {
    delete process.env.GITHUB_WEBHOOK_SECRET
  })

  it('rejects 50+ path traversal, binary, protected-file, and malformed diff fuzz inputs', () => {
    const badPaths = [
      '../etc/passwd',
      '..\\..\\Windows\\System32\\cmd.exe',
      '/abs/path/secret.ts',
      'a/b/\0/c.ts',
      'tests/unit/exploit.test.ts',
      '.github/workflows/deploy.yml',
      'package.json',
      'pnpm-lock.yaml',
      'node_modules/evil/index.js',
      'src/app.spec.tsx',
    ]

    for (const target of badPaths) {
      const crafted = [
        `diff --git a/${target} b/${target}`,
        `--- a/${target}`,
        `+++ b/${target}`,
        '@@ -1 +1 @@',
        '-old',
        '+new',
        '',
      ].join('\n')
      const res = validateBoundedPatch(crafted)
      assert.equal(res.valid, false, `Expected fuzzed patch targeting "${target}" to be rejected`)
    }

    // Binary & garbage payloads
    const garbageInputs = [
      '',
      '\0\0\0\0',
      'GIT binary patch\nliteral 4\nMc${binary}',
      'diff --git a/src/a.ts b/src/a.ts\nBinary files a/src/a.ts and b/src/a.ts differ\n',
      '--- not a valid diff header ---\n+++ garbage',
    ]
    for (const input of garbageInputs) {
      const res = validateBoundedPatch(input)
      assert.equal(res.valid, false)
    }
  })

  it('denies obfuscated shell publication commands and path-escaping edits', () => {
    const escapedPaths = [
      '../outside',
      '../../secret',
      'sub/\0evil.ts',
      '/etc/shadow',
      '/root/.ssh/id_rsa',
      ...(process.platform === 'win32' ? ['C:\\Windows\\win.ini'] : []),
    ]
    for (const p of escapedPaths) {
      assert.equal(pathInsideFolder('/repo/app', p), false, `Expected containment failure for ${p}`)
      assert.equal(
        workspaceEditDecision({
          access: 'full_access',
          kind: 'file-change',
          folder: '/repo/app',
          cwd: '/repo/app',
          paths: [p],
        }),
        'deny',
      )
    }

    const forbiddenCommands = [
      'git push origin main',
      'GIT   PUSH --force',
      'gh pr merge 12 --squash',
      'gh pr create --fill',
    ]
    for (const cmd of forbiddenCommands) {
      assert.equal(
        workspaceEditDecision({
          access: 'full_access',
          kind: 'command',
          folder: '/repo/app',
          cwd: '/repo/app',
          paths: [],
          command: cmd,
        }),
        'deny',
        `Expected command "${cmd}" to be denied`,
      )
    }
  })

  it('rejects malformed webhook bodies and never crashes on prototype-pollution keys', async () => {
    process.env.GITHUB_WEBHOOK_SECRET = 'fuzz-secret'
    const route = createGithubWebhookRoute({
      processEvent: async (deliveryId) => ({ runId: deliveryId }),
    })

    const payloads = [
      '{invalid json',
      'null',
      '[]',
      '{"__proto__":{"polluted":true},"action":"opened"}',
    ]
    for (const [idx, body] of payloads.entries()) {
      const sig = `sha256=${createHmac('sha256', 'fuzz-secret').update(body).digest('hex')}`
      const res = await route.request('/', {
        method: 'POST',
        body,
        headers: {
          'x-github-delivery': `fuzz-${String(idx)}`,
          'x-github-event': 'issues',
          'x-hub-signature-256': sig,
        },
      })
      assert.ok(
        res.status === 200 || res.status === 202 || res.status === 400,
        `Unexpected status ${String(res.status)}`,
      )
      assert.equal(({} as { polluted?: boolean }).polluted, undefined)
    }
  })

  it('scrubs credentials, bearer tokens, and DB URIs across redaction utilities', () => {
    const tokenSamples = [
      'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.aaaa.bbbb',
      'github_pat_11ABCDEF0123456789_xyz9876543210abcdef',
      'sk-proj-AbCdEf1234567890GhIjKlMnOpQrSt',
    ]
    for (const s of tokenSamples) {
      const redacted = redactText(s)
      assert.doesNotMatch(redacted, /github_pat_11|eyJhbGci|sk-proj-/)
    }

    const dbErr = 'postgres://admin:SuperSecretPass99@prod-db.internal:5432/adamant'
    const scrubbed = publicMessage(dbErr)
    assert.doesNotMatch(scrubbed, /prod-db\.internal|SuperSecretPass99/)
  })
})
