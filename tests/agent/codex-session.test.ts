import assert from 'node:assert/strict'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import {
  HarnessSessionRef,
  type HarnessEvent,
  type SessionSettings,
} from '../../packages/contract/src/workspace-sessions.ts'
import { type HarnessSession } from '../../server/orchestrator/session-harness.ts'
import { CodexSessionHarness } from '../../server/orchestrator/codex-session.ts'

const fixture = fileURLToPath(new URL('./fixtures/codex-app-server.ts', import.meta.url))
const settings = (cwd: string): SessionSettings => ({
  cwd,
  sandbox: 'workspace-write',
  approvals: 'ask',
})
async function setup(mode = 'normal', overrides: Partial<SessionSettings> = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'adamant-session-'))
  const harness = new CodexSessionHarness({
    executable: process.execPath,
    args: ['--experimental-strip-types', fixture],
    env: { ...process.env, ADAMANT_CODEX_FIXTURE_MODE: mode },
    // The timeout fixture never answers the turn. The same budget covers process
    // startup, so it has to outlast a busy machine or initialize fails first.
    requestTimeoutMs: mode === 'timeout' ? 10_000 : 30_000,
  })
  const session = await harness.openSession({ ...settings(directory), ...overrides })
  return {
    session,
    harness,
    directory,
    async close() {
      await session.close()
      await rm(directory, { recursive: true, force: true })
    },
  }
}
const input = (events: HarnessEvent[]) => ({
  prompt: 'Investigate the repository',
  signal: new AbortController().signal,
  onEvent: async (event: HarnessEvent) => {
    events.push(event)
  },
})

test(
  'starts a Codex session through a Windows CLI shim',
  { skip: process.platform !== 'win32' },
  async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'adamant codex shim-'))
    const shim = path.join(directory, 'codex.cmd')
    let session: HarnessSession | undefined
    try {
      await writeFile(shim, `@echo off\r\nnode "${fixture}" %*\r\n`)
      session = await new CodexSessionHarness({
        args: [],
        env: { ...process.env, ADAMANT_CODEX_CLI: shim },
      }).openSession(settings(directory))
      assert.equal(session.ref.nativeSessionId, 'native-session')
    } finally {
      await session?.close()
      await rm(directory, { recursive: true, force: true })
    }
  },
)

test('native sessions stream two ordered turns and retain their harness-scoped reference', async () => {
  const f = await setup()
  try {
    const events: HarnessEvent[] = []
    const first = await f.session.runTurn(input(events))
    const second = await f.session.runTurn(input(events))
    assert.equal(first.status, 'completed')
    assert.equal(second.nativeTurnId, 'turn-2')
    assert.equal(second.status, 'completed')
    assert.deepEqual(f.session.ref, { harness: 'codex', nativeSessionId: 'native-session' })
    const firstTurnEvents = events.slice(
      0,
      events.findIndex((event) => event.type === 'turn.completed') + 1,
    )
    const lifecycle = firstTurnEvents.reduce<string[]>((types, event) => {
      if (types.at(-1) !== event.type) types.push(event.type)
      return types
    }, [])
    assert.deepEqual(lifecycle, [
      'turn.started',
      'item.started',
      'text.delta',
      'item.completed',
      'turn.completed',
    ])
    assert.equal(
      firstTurnEvents
        .filter((event) => event.type === 'text.delta')
        .map((event) => (event.type === 'text.delta' ? event.text : ''))
        .join(''),
      'Reply 1',
    )
    assert.ok(first.durationMs >= 0)
    assert.equal(f.session.capabilities.nativeResume, true)
  } finally {
    await f.close()
  }
})

test('resume passes the native session reference to a fresh process', async () => {
  const f = await setup()
  let resumed: HarnessSession | undefined
  try {
    await f.session.runTurn(input([]))
    const ref = f.session.ref
    await f.session.close()
    resumed = await f.harness.openSession(settings(f.directory), { resume: ref })
    assert.deepEqual(resumed.ref, ref)
    assert.equal((await resumed.runTurn(input([]))).status, 'completed')
    await assert.rejects(
      f.harness.openSession(settings(f.directory), {
        resume: { harness: 'claude-code', nativeSessionId: ref.nativeSessionId },
      }),
      /another harness/,
    )
  } finally {
    await resumed?.close()
    await f.close()
  }
})

for (const mode of ['command-approval', 'file-approval']) {
  test(`${mode} is scoped and explicit; absent callback denies`, async () => {
    const f = await setup(mode)
    try {
      const events: HarnessEvent[] = []
      await f.session.runTurn({
        ...input(events),
        onApproval: async (approval) => {
          assert.equal(approval.kind, mode === 'file-approval' ? 'file-change' : 'command')
          if (mode === 'file-approval') {
            assert.equal(approval.cwd, await realpath(f.directory))
            assert.deepEqual(approval.changes, [
              {
                path: 'src/example.ts',
                diff: '@@ -1 +1 @@\n-old\n+new',
                truncated: false,
              },
            ])
          }
          return 'allow'
        },
      })
      const text = events.find((event) => event.type === 'text.delta')
      assert.equal(text?.type === 'text.delta' ? text.text : '', '{"decision":"accept"}')
      const denied: HarnessEvent[] = []
      await f.session.runTurn(input(denied))
      assert.ok(
        denied.some((event) => event.type === 'text.delta' && event.text.includes('decline')),
      )
    } finally {
      await f.close()
    }
  })
}

test('a hosted GitHub file update asks once and displays the exact target', async () => {
  const f = await setup('github-update-file')
  try {
    for (const [decision, action, content] of [
      ['allow', 'accept', {}],
      ['deny', 'decline', null],
      ['cancel', 'cancel', null],
    ] as const) {
      const events: HarnessEvent[] = []
      await f.session.runTurn({
        ...input(events),
        onApproval: async (approval) => {
          assert.equal(approval.kind, 'github-write')
          assert.equal(
            approval.description,
            'Repository: owner/cart\nBranch: main\nFile: src/cart.js',
          )
          return decision
        },
      })
      assert.equal(events.filter((event) => event.type === 'approval.requested').length, 1)
      const text = events.find((event) => event.type === 'text.delta')
      assert.equal(
        text?.type === 'text.delta' ? text.text : '',
        JSON.stringify({ action, content, _meta: null }),
      )
    }
    const withoutUi: HarnessEvent[] = []
    await f.session.runTurn(input(withoutUi))
    assert.ok(
      withoutUi.some(
        (event) => event.type === 'text.delta' && event.text.includes('"action":"cancel"'),
      ),
    )
  } finally {
    await f.close()
  }
})

for (const [mode, target] of [
  ['github-create-tree', 'Files:\n  src/cart.js\n  .github/workflows/ci.yml'],
  ['github-create-commit', `Parent commit: ${'a'.repeat(40)}\nFile tree: ${'a'.repeat(40)}`],
  ['github-update-ref', `Branch: main\nCommit: ${'a'.repeat(40)}`],
] as const) {
  test(`${mode} asks for approval with the specific GitHub target`, async () => {
    const f = await setup(mode)
    try {
      const events: HarnessEvent[] = []
      await f.session.runTurn({
        ...input(events),
        onApproval: async (approval) => {
          assert.equal(approval.kind, 'github-write')
          assert.ok(approval.description.includes('Repository: owner/cart'))
          assert.ok(approval.description.includes(target))
          assert.ok(!approval.description.includes('file contents'))
          return 'allow'
        },
      })
      assert.equal(events.filter((event) => event.type === 'approval.requested').length, 1)
      const response = events.find((event) => event.type === 'text.delta')
      assert.equal(response?.text, '{"action":"accept","content":{},"_meta":null}')
    } finally {
      await f.close()
    }
  })
}

for (const mode of [
  'wrong-scope-approval',
  'unknown-request',
  'github-wrong-turn',
  'github-untrusted-server',
  'github-other-tool',
  'github-force-ref',
  'github-merge-commit',
  'github-replace-tree',
  'github-delete-entry',
  'github-conflicting-destination',
]) {
  test(`${mode} never reaches the approval callback`, async () => {
    const f = await setup(mode)
    try {
      let called = false
      const events: HarnessEvent[] = []
      await f.session.runTurn({
        ...input(events),
        onApproval: async () => {
          called = true
          return 'allow'
        },
      })
      assert.equal(called, false)
      assert.ok(
        events.some(
          (event) => event.type === 'text.delta' && /decline|cancel|Unsupported/.test(event.text),
        ),
      )
    } finally {
      await f.close()
    }
  })
}

test('deny policy cannot be overridden by an approval callback', async () => {
  const f = await setup('command-approval', { approvals: 'deny' })
  try {
    const events: HarnessEvent[] = []
    await f.session.runTurn({ ...input(events), onApproval: async () => 'allow' })
    assert.ok(events.some((event) => event.type === 'text.delta' && event.text.includes('decline')))
    assert.equal(
      events.some((event) => event.type === 'approval.requested'),
      false,
    )
  } finally {
    await f.close()
  }
})

for (const mode of ['hold', 'cancel-startup']) {
  test(`cancellation interrupts ${mode} without reporting success`, async () => {
    const f = await setup(mode)
    try {
      const controller = new AbortController()
      const events: HarnessEvent[] = []
      const result = await f.session.runTurn({
        ...input(events),
        signal: controller.signal,
        onEvent: async (event) => {
          events.push(event)
          if (event.type === 'turn.started') controller.abort()
        },
      })
      assert.equal(result.status, 'interrupted')
      assert.equal(events.at(-1)?.type, 'turn.completed')
    } finally {
      await f.close()
    }
  })
}

test('steering requires a live turn and a second concurrent turn is rejected', async () => {
  const f = await setup('hold')
  try {
    await assert.rejects(f.session.steer('Continue'), /no steerable/)
    const events: HarnessEvent[] = []
    const result = await f.session.runTurn({
      ...input(events),
      onEvent: async (event) => {
        events.push(event)
        if (event.type === 'turn.started') {
          await assert.rejects(f.session.runTurn(input([])), /active turn/)
          await f.session.steer('Use the latest evidence')
        }
      },
    })
    assert.equal(result.status, 'completed')
  } finally {
    await f.close()
  }
})

for (const mode of ['malformed', 'oversized', 'timeout', 'rpc-error']) {
  test(`${mode} stops the session and never retries the turn`, async () => {
    const f = await setup(mode)
    try {
      await assert.rejects(f.session.runTurn(input([])), /Codex|Native/)
      await assert.rejects(f.session.runTurn(input([])), /closed/)
    } finally {
      await f.close()
    }
  })
}

test('completion before turn/start acknowledgment is retained', async () => {
  const f = await setup('early-completion')
  try {
    assert.equal((await f.session.runTurn(input([]))).status, 'completed')
  } finally {
    await f.close()
  }
})

test('native failure remains failure, and failed consumers stop execution', async () => {
  const f = await setup('failed')
  try {
    const result = await f.session.runTurn(input([]))
    assert.equal(result.status, 'failed')
    assert.equal(result.error, 'Provider unavailable')
    await assert.rejects(
      f.session.runTurn({
        ...input([]),
        onEvent: async () => {
          throw new Error('Persistence unavailable')
        },
      }),
      /event handler failed/,
    )
  } finally {
    await f.close()
  }
})

test('pre-aborted turns and invalid settings cannot start inference', async () => {
  const f = await setup()
  try {
    const controller = new AbortController()
    controller.abort(new Error('Cancelled before admission'))
    await assert.rejects(
      f.session.runTurn({ ...input([]), signal: controller.signal }),
      /Cancelled before admission/,
    )
    await assert.rejects(f.harness.openSession(settings('relative')), /absolute/)
    assert.equal(
      HarnessSessionRef.safeParse({ harness: 'unregistered', nativeSessionId: 'x' }).success,
      false,
    )
    assert.equal((await f.session.runTurn(input([]))).nativeTurnId, 'turn-1')
  } finally {
    await f.close()
  }
})
