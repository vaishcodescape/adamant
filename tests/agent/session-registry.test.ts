import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  type HarnessCapabilities,
  type HarnessSessionRef,
  type NativeHarnessId,
  type SessionSettings,
} from '../../packages/contract/src/workspace-sessions.ts'
import { SessionHarnessRegistry } from '../../server/orchestrator/session-registry.ts'
import {
  type HarnessSession,
  type SessionHarness,
} from '../../server/orchestrator/session-harness.ts'

function fakeHarness(id: NativeHarnessId, overrides: Partial<HarnessCapabilities> = {}) {
  const capabilities: HarnessCapabilities = {
    harness: id,
    nativeResume: true,
    textStreaming: true,
    cancellation: true,
    steering: true,
    approvals: true,
    editableWorkspace: true,
    ...overrides,
  }
  let opened: { settings: SessionSettings; resume?: HarnessSessionRef } | undefined
  const session: HarnessSession = {
    ref: { harness: id, nativeSessionId: `${id}-session` },
    capabilities,
    async runTurn() {
      return { nativeTurnId: `${id}-turn`, status: 'completed', durationMs: 0 }
    },
    async steer() {},
    async close() {},
  }
  const adapter: SessionHarness = {
    capabilities,
    async openSession(settings, options) {
      opened = { settings, ...(options?.resume ? { resume: options.resume } : {}) }
      return session
    },
  }
  return {
    adapter,
    session,
    get opened() {
      return opened
    },
  }
}

const settings: SessionSettings = {
  cwd: '/workspace',
  sandbox: 'read-only',
  approvals: 'deny',
}

test('registry dispatches supported provider sessions and reports only installed capabilities', async () => {
  const codex = fakeHarness('codex')
  const registry = new SessionHarnessRegistry([codex.adapter])
  assert.deepEqual(
    registry.capabilities().map((capability) => capability.harness),
    ['codex'],
  )
  const session = await registry.openSession('codex', settings)
  assert.equal(session, codex.session)
  assert.deepEqual(codex.opened, { settings })
})

test('a known but unregistered provider is unavailable and is never invoked', async () => {
  let called = false
  const codex = fakeHarness('codex')
  const registry = new SessionHarnessRegistry([
    {
      ...codex.adapter,
      async openSession() {
        called = true
        return codex.session
      },
    },
  ])
  await assert.rejects(registry.openSession('claude-code', settings), /not available/)
  assert.equal(called, false)
})

test('resume references cannot cross provider boundaries', async () => {
  const codex = fakeHarness('codex')
  const registry = new SessionHarnessRegistry([codex.adapter])
  await assert.rejects(
    registry.openSession('codex', settings, {
      resume: { harness: 'cursor', nativeSessionId: 'cursor-session' },
    }),
    /another harness/,
  )
  assert.equal(codex.opened, undefined)
})

test('resume, workspace edits, and approval prompts require declared capabilities', async () => {
  const limited = fakeHarness('cursor', {
    nativeResume: false,
    editableWorkspace: false,
    approvals: false,
  })
  const registry = new SessionHarnessRegistry([limited.adapter])
  await assert.rejects(
    registry.openSession('cursor', settings, {
      resume: { harness: 'cursor', nativeSessionId: 'cursor-session' },
    }),
    /does not support native resume/,
  )
  await assert.rejects(
    registry.openSession('cursor', { ...settings, sandbox: 'workspace-write' }),
    /does not support workspace edits/,
  )
  await assert.rejects(
    registry.openSession('cursor', { ...settings, approvals: 'ask' }),
    /does not support approvals/,
  )
  assert.equal(limited.opened, undefined)
})
