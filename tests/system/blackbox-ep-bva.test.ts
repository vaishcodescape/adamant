import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { afterEach, describe, it } from 'node:test'
import { RunStatusSchema, type RunStatus } from '../../packages/contract/src/index.ts'
import { createGithubWebhookRoute } from '../../server/api/webhooks/github.ts'
import { workspaceEditDecision } from '../../server/orchestrator/workspace-edit-policy.ts'
import { validateBoundedPatch } from '../../server/security/bounded-patch-policy.ts'

function buildDiff(file: string, changedLines: number): string {
  const added = Math.max(1, changedLines - 1)
  const news = Array.from({ length: added }, (_, i) => `+export const v${String(i)} = 1`).join('\n')
  return [
    `diff --git a/${file} b/${file}`,
    `--- a/${file}`,
    `+++ b/${file}`,
    `@@ -1,1 +1,${String(added)} @@`,
    '-export const orig = 0',
    news,
    '',
  ].join('\n')
}

describe('Black-Box System Tests: Equivalence Partitioning (Webhooks)', () => {
  afterEach(() => {
    delete process.env.GITHUB_WEBHOOK_SECRET
  })

  it('partitions webhook requests into missing sig, malformed hex, bad HMAC, and valid signed delivery', async () => {
    process.env.GITHUB_WEBHOOK_SECRET = 'top-secret-webhook-key'
    const route = createGithubWebhookRoute({
      processEvent: async (deliveryId) => ({ runId: `run-${deliveryId}` }),
    })

    const body = JSON.stringify({ action: 'completed', workflow_run: { id: 101 } })
    const validSig = `sha256=${createHmac('sha256', 'top-secret-webhook-key').update(body).digest('hex')}`

    // Partition 1: missing signature -> 401
    const missingSig = await route.request('/', {
      method: 'POST',
      body,
      headers: { 'x-github-delivery': 'd1', 'x-github-event': 'workflow_run' },
    })
    assert.equal(missingSig.status, 401)

    // Partition 2: non-sha256 or non-hex length -> 401
    const malformedSig = await route.request('/', {
      method: 'POST',
      body,
      headers: {
        'x-github-delivery': 'd2',
        'x-github-event': 'workflow_run',
        'x-hub-signature-256': 'sha1=deadbeef',
      },
    })
    assert.equal(malformedSig.status, 401)

    // Partition 3: wrong digest (timingSafeEqual length match, value mismatch) -> 401
    const wrongSig = await route.request('/', {
      method: 'POST',
      body,
      headers: {
        'x-github-delivery': 'd3',
        'x-github-event': 'workflow_run',
        'x-hub-signature-256': `sha256=${'0'.repeat(64)}`,
      },
    })
    assert.equal(wrongSig.status, 401)

    // Partition 4: valid signature & headers -> accepted (202 queued)
    const accepted = await route.request('/', {
      method: 'POST',
      body,
      headers: {
        'x-github-delivery': 'd4',
        'x-github-event': 'workflow_run',
        'x-hub-signature-256': validSig,
      },
    })
    assert.equal(accepted.status, 202)
  })
})

describe('Black-Box System Tests: Boundary Value Analysis (Bounded Patch Policy)', () => {
  it('verifies file count boundaries: 0 empty fail, 1 pass, 3 max pass, 4 over-limit fail', () => {
    assert.equal(validateBoundedPatch('').valid, false)
    assert.equal(validateBoundedPatch('   \n').valid, false)

    assert.equal(validateBoundedPatch(buildDiff('src/a.ts', 1)).valid, true)

    const threeFiles =
      buildDiff('src/a.ts', 1) + buildDiff('src/b.ts', 1) + buildDiff('src/c.ts', 1)
    const threeRes = validateBoundedPatch(threeFiles)
    assert.equal(threeRes.valid, true)
    assert.equal(threeRes.fileCount, 3)

    const fourFiles = threeFiles + buildDiff('src/d.ts', 1)
    const fourRes = validateBoundedPatch(fourFiles)
    assert.equal(fourRes.valid, false)
    assert.ok(fourRes.errors.some((e) => e.code === 'ERR_MAX_FILES_EXCEEDED'))
  })

  it('verifies changed-line boundaries: 150 pass vs 151 over-limit fail', () => {
    const exactlyMax = validateBoundedPatch(buildDiff('src/exact.ts', 150))
    assert.equal(exactlyMax.valid, true)
    assert.equal(exactlyMax.changedLines, 150)

    const overMax = validateBoundedPatch(buildDiff('src/over.ts', 151))
    assert.equal(overMax.valid, false)
    assert.ok(overMax.errors.some((e) => e.code === 'ERR_MAX_LINES_EXCEEDED'))
  })
})

describe('Black-Box System Tests: Decision Table (Workspace Edit Access & Publication Guard)', () => {
  const cases: ReadonlyArray<{
    readonly access: 'supervised' | 'auto_accept_edits' | 'full_access'
    readonly kind: 'file-change' | 'command'
    readonly path: string
    readonly command?: string
    readonly expected: 'allow' | 'ask' | 'deny'
  }> = [
    { access: 'supervised', kind: 'file-change', path: 'src/app.ts', expected: 'ask' },
    { access: 'auto_accept_edits', kind: 'file-change', path: 'src/app.ts', expected: 'allow' },
    {
      access: 'auto_accept_edits',
      kind: 'command',
      path: '.',
      command: 'pnpm test',
      expected: 'deny',
    },
    { access: 'full_access', kind: 'command', path: '.', command: 'pnpm test', expected: 'allow' },
    {
      access: 'full_access',
      kind: 'command',
      path: '.',
      command: 'git push origin main',
      expected: 'deny',
    },
    {
      access: 'full_access',
      kind: 'command',
      path: '.',
      command: 'gh pr create',
      expected: 'deny',
    },
    { access: 'full_access', kind: 'file-change', path: '../outside.ts', expected: 'deny' },
  ]

  for (const tc of cases) {
    it(`decides ${tc.expected} for access=${tc.access} kind=${tc.kind} (${tc.command ?? tc.path})`, () => {
      const actual = workspaceEditDecision({
        access: tc.access,
        kind: tc.kind,
        folder: '/workspace/repo',
        cwd: '/workspace/repo',
        paths: tc.kind === 'file-change' ? [tc.path] : [],
        ...(tc.command ? { command: tc.command } : {}),
      })
      assert.equal(actual, tc.expected)
    })
  }
})

describe('Black-Box System Tests: Contract Enums & RunStatus State Coverage', () => {
  it('validates every RunStatus state and rejects invalid state names', () => {
    const expectedStates: RunStatus[] = [
      'queued',
      'running',
      'report_only',
      'awaiting_hitl',
      'changes_requested',
      'publishing',
      'succeeded',
      'aborted',
      'failed',
    ]
    for (const st of expectedStates) {
      assert.equal(RunStatusSchema.parse(st), st)
    }
    assert.equal(RunStatusSchema.safeParse('invalid_state').success, false)
  })
})
