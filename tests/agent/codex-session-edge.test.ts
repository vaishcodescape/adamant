import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import {
  type HarnessEvent,
  type SessionSettings,
} from '../../packages/contract/src/workspace-sessions.ts'
import { CodexSessionHarness } from '../../server/orchestrator/codex-session.ts'
import { SessionTextRedactor } from '../../server/orchestrator/session-redactor.ts'

const fixture = fileURLToPath(new URL('./fixtures/codex-edge-server.ts', import.meta.url))
const settings = (cwd: string, overrides: Partial<SessionSettings> = {}): SessionSettings => ({
  cwd,
  sandbox: 'workspace-write',
  approvals: 'ask',
  ...overrides,
})
async function setup(mode = 'normal', requestTimeoutMs = 1000) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'adamant-codex-edge-'))
  const harness = new CodexSessionHarness({
    executable: process.execPath,
    args: ['--experimental-strip-types', fixture],
    env: {
      ...process.env,
      ADAMANT_CODEX_EDGE_MODE: mode,
      ADAMANT_CODEX_EDGE_CWD: directory,
    },
    requestTimeoutMs,
  })
  return {
    directory,
    harness,
    async open(overrides: Partial<SessionSettings> = {}) {
      return harness.openSession(settings(directory, overrides))
    },
    async cleanup() {
      await rm(directory, { recursive: true, force: true })
    },
  }
}
const input = (
  signal = new AbortController().signal,
  onEvent?: (event: HarnessEvent) => Promise<void>,
) => ({
  prompt: 'Check the change',
  signal,
  onEvent: onEvent ?? (async () => {}),
})

test('spawn failure and native child exit reject and clean up the session', async () => {
  const f = await setup('exit-on-turn')
  try {
    const missing = new CodexSessionHarness({ executable: path.join(f.directory, 'missing-codex') })
    await assert.rejects(missing.openSession(settings(f.directory)), /start Codex|Codex app-server/)
    const session = await f.open()
    await assert.rejects(session.runTurn(input()), /Codex app-server exited/)
    await assert.rejects(session.runTurn(input()), /closed/)
    await session.close()
  } finally {
    await f.cleanup()
  }
})

test('cancellation before turn/start acknowledgment interrupts the identified native turn', async () => {
  const f = await setup('hold-until-interrupt')
  const session = await f.open()
  try {
    const controller = new AbortController()
    const seen: HarnessEvent[] = []
    const result = await session.runTurn(
      input(controller.signal, async (event) => {
        seen.push(event)
        if (event.type === 'turn.started') controller.abort()
      }),
    )
    assert.equal(result.status, 'interrupted')
    assert.deepEqual(
      seen.map((event) => event.type),
      ['turn.started', 'turn.completed'],
    )
  } finally {
    await session.close()
    await f.cleanup()
  }
})

test('turn deadline ends the session even when the native turn never completes', async () => {
  const f = await setup('hold-until-interrupt')
  const session = await f.open()
  try {
    await assert.rejects(session.runTurn({ ...input(), timeoutMs: 20 }), /Codex turn timed out/)
    await assert.rejects(session.runTurn(input()), /closed/)
  } finally {
    await session.close()
    await f.cleanup()
  }
})

test('unacknowledged interruption is bounded and tears down the native process', async () => {
  const f = await setup('ignore-interrupt')
  const session = await f.open()
  try {
    const controller = new AbortController()
    const running = session.runTurn(
      input(controller.signal, async (event) => {
        if (event.type === 'turn.started') controller.abort()
      }),
    )
    await assert.rejects(running, /Codex turn\/interrupt response timed out/)
    await assert.rejects(session.runTurn(input()), /closed/)
  } finally {
    await session.close()
    await f.cleanup()
  }
})

test('startup rejects a native session or working directory mismatch', async () => {
  for (const [mode, ref] of [
    ['mismatched-cwd', undefined],
    ['mismatched-session', { harness: 'codex' as const, nativeSessionId: 'expected-session' }],
  ] as const) {
    const f = await setup(mode)
    try {
      await assert.rejects(
        f.harness.openSession(settings(f.directory), ref ? { resume: ref } : undefined),
        /different workspace|different native session/,
      )
    } finally {
      await f.cleanup()
    }
  }
})

test('foreign and stale turn events are ignored while current turn events are delivered', async () => {
  const f = await setup('stale-events')
  const session = await f.open()
  try {
    const events: HarnessEvent[] = []
    const result = await session.runTurn(
      input(undefined, async (event) => {
        events.push(event)
      }),
    )
    assert.equal(result.status, 'completed')
    assert.deepEqual(
      events.map((event) => event.type),
      ['turn.started', 'text.delta', 'turn.completed'],
    )
    assert.equal(events[1]?.type === 'text.delta' ? events[1].text : '', 'fresh')
  } finally {
    await session.close()
    await f.cleanup()
  }
})

test('event consumer errors fail the turn and the session', async () => {
  const f = await setup()
  const session = await f.open()
  try {
    await assert.rejects(
      session.runTurn(
        input(undefined, async () => {
          throw new Error('durable write failed')
        }),
      ),
      /event handler failed/,
    )
    await assert.rejects(session.runTurn(input()), /closed/)
  } finally {
    await session.close()
    await f.cleanup()
  }
})

test('approval and sandbox policy are sent in the native turn request', async () => {
  const f = await setup('policy')
  const session = await f.open({ sandbox: 'read-only', approvals: 'deny', effort: 'high' })
  try {
    const events: HarnessEvent[] = []
    await session.runTurn(
      input(undefined, async (event) => {
        events.push(event)
      }),
    )
    const observed = events.find((event) => event.type === 'text.delta')
    assert.equal(observed?.type === 'text.delta', true)
    const wire = JSON.parse(observed?.type === 'text.delta' ? observed.text : '{}') as Record<
      string,
      unknown
    >
    assert.equal(wire.approvalPolicy, 'never')
    assert.deepEqual(wire.sandboxPolicy, { type: 'readOnly', networkAccess: false })
    assert.equal(wire.effort, 'high')
    assert.deepEqual(wire.input, [{ type: 'text', text: 'Check the change' }])
  } finally {
    await session.close()
    await f.cleanup()
  }
})

test('responses without result or error reject initialize and turn/start instead of hanging', async () => {
  const bounded = <T>(operation: Promise<T>) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('edge test wait expired')), 600)
    })
    return Promise.race([operation, deadline]).finally(() => clearTimeout(timer))
  }
  const startup = await setup('missing-initialize-result')
  try {
    await assert.rejects(
      bounded(startup.harness.openSession(settings(startup.directory))),
      /Invalid Codex protocol frame/,
    )
  } finally {
    await startup.cleanup()
  }

  const turn = await setup('missing-turn-result')
  const session = await turn.open()
  try {
    await assert.rejects(bounded(session.runTurn(input())), /Invalid Codex protocol frame/)
    await session.close()
  } finally {
    await turn.cleanup()
  }
})

test('approval event persistence failure rejects the turn instead of becoming unsupported approval', async () => {
  const f = await setup('approval-callback-error')
  const session = await f.open()
  let approvalCallbackCalled = false
  try {
    await assert.rejects(
      session.runTurn({
        ...input(undefined, async (event) => {
          if (event.type === 'approval.requested') throw new Error('persistence unavailable')
        }),
        onApproval: async () => {
          approvalCallbackCalled = true
          return 'allow'
        },
      }),
      /event handler failed/,
    )
    assert.equal(approvalCallbackCalled, false)
    await assert.rejects(session.runTurn(input()), /closed/)
  } finally {
    await session.close()
    await f.cleanup()
  }
})

const redactionCases: [string, string][] = [
  ['split-token', `ghp_${'a'.repeat(32)}`],
  ['split-bearer', `Bearer ${'b'.repeat(24)}`],
  ['split-private-key', 'PRIVATE KEY DATA'],
  ['unterminated-private-key', 'PRIVATE KEY DATA'],
  ['multiple-private-keys', `${'a'.repeat(24)}\n-----END PRIVATE KEY-----`],
  ['complete-then-unterminated-private-key', 'b'.repeat(24)],
]
for (const [mode, secret] of redactionCases) {
  test(`${mode} is redacted across streamed deltas while public text remains`, async () => {
    const f = await setup(mode)
    const session = await f.open()
    try {
      const events: HarnessEvent[] = []
      await session.runTurn(
        input(undefined, async (event) => {
          events.push(event)
        }),
      )
      const streamed = events
        .filter((event) => event.type === 'text.delta')
        .map((event) => (event.type === 'text.delta' ? event.text : ''))
        .join('')
      const completed = events.find((event) => event.type === 'item.completed')
      assert.ok(streamed.includes('Public answer'))
      assert.ok(streamed.includes('[redacted]'))
      assert.equal(streamed.includes(secret), false)
      assert.equal(completed?.type === 'item.completed' && completed.text.includes(secret), false)
    } finally {
      await session.close()
      await f.cleanup()
    }
  })
}

test(
  'closing Codex kills same-group descendants that ignore SIGTERM',
  { skip: process.platform === 'win32' },
  async () => {
    const f = await setup('descendant-cleanup')
    const session = await f.open()
    let descendantPid: number | undefined
    try {
      const events: HarnessEvent[] = []
      await session.runTurn(
        input(undefined, async (event) => {
          events.push(event)
        }),
      )
      const pidEvent = events.find((event) => event.type === 'text.delta')
      const pidText = pidEvent?.type === 'text.delta' ? pidEvent.text : ''
      descendantPid = Number.parseInt(pidText, 10)
      assert.ok(Number.isInteger(descendantPid) && descendantPid > 0)
      await session.close()
      const deadline = Date.now() + 3000
      while (Date.now() < deadline) {
        try {
          process.kill(descendantPid, 0)
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ESRCH') return
          throw error
        }
        await new Promise((resolve) => setTimeout(resolve, 25))
      }
      assert.fail(`Codex descendant ${descendantPid} remained alive after session close`)
    } finally {
      if (descendantPid) {
        try {
          process.kill(descendantPid, 'SIGKILL')
        } catch {
          // The process may already have exited after the assertion.
        }
      }
      await session.close()
      await f.cleanup()
    }
  },
)

test('approval requests with unsafe execution context are declined before callbacks', async () => {
  const f = await setup('unsafe-approval')
  const session = await f.open()
  let approvalCallbackCalled = false
  try {
    const events: HarnessEvent[] = []
    await session.runTurn({
      ...input(undefined, async (event) => {
        events.push(event)
      }),
      onApproval: async () => {
        approvalCallbackCalled = true
        return 'allow'
      },
    })
    assert.equal(approvalCallbackCalled, false)
    assert.equal(
      events.some((event) => event.type === 'approval.requested'),
      false,
    )
    const answer = events.find((event) => event.type === 'text.delta')
    assert.equal(answer?.type === 'text.delta' ? answer.text : '', '{"decision":"decline"}')
  } finally {
    await session.close()
    await f.cleanup()
  }
})

test('ordinary dashed Markdown streams progressively and does not weaken later PEM masking', () => {
  const redactor = new SessionTextRedactor()
  let output = redactor.push('-----\n')
  const ordinary = 'ordinary words '.repeat(1000)
  for (let index = 0; index < 5; index++) output += redactor.push(ordinary)
  assert.ok(output.includes('ordinary words'))
  assert.ok(output.length > 64_000)

  const privateKey = `-----BEGIN PRIVATE KEY-----\n${'secret-material-'.repeat(3)}\n-----END PRIVATE KEY-----`
  output += redactor.push(`\n${privateKey}`, true)
  assert.ok(output.includes('-----'))
  assert.ok(output.includes('[redacted]'))
  assert.equal(output.includes('secret-material'), false)
})
