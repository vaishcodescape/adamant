import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { CodexSessionHarness } from '../server/orchestrator/codex-session.ts'

// Exercises the installed binary's handshake and thread protocol without inference or edits.
const directory = await mkdtemp(path.join(os.tmpdir(), 'adamant-codex-smoke-'))
let session
try {
  session = await new CodexSessionHarness().openSession({
    cwd: directory,
    sandbox: 'read-only',
    approvals: 'deny',
  })
  assert.equal(session.ref.harness, 'codex')
  assert.ok(session.ref.nativeSessionId)
  console.log('Codex app-server handshake and native thread creation passed (no inference).')
} finally {
  await session?.close()
  await rm(directory, { recursive: true, force: true })
}
