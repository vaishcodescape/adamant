// Run after pnpm build with NEON_DATABASE_URL pointing at a migrated scratch database:
// pnpm exec electron scripts/smoke-local-host.mjs
import { app, utilityProcess } from 'electron'
import { mkdtempSync, writeFileSync, rmSync, mkdirSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url))
const directory = mkdtempSync(path.join(tmpdir(), 'adamant-host-smoke-'))
const repository = path.join(directory, 'repository')
mkdirSync(repository)
const git = (args) =>
  execFileSync('git', ['-c', 'core.hooksPath=', ...args], { cwd: repository, stdio: 'pipe' })
git(['init'])
git(['config', 'user.name', 'Adamant test'])
git(['config', 'user.email', 'adamant-test@example.com'])
writeFileSync(path.join(repository, 'source.ts'), 'export const value = 1\n')
git(['add', 'source.ts'])
git(['commit', '-m', 'Test fixture'])
let child
let nextId = 0
const pending = new Map()
let readyResolve
let readyReject
let ready
function launch() {
  ready = new Promise((resolve, reject) => {
    readyResolve = resolve
    readyReject = reject
  })
  const env = { ...process.env }
  delete env.OPENAI_API_KEY
  child = utilityProcess.fork(
    path.resolve(scriptDirectory, '../apps/desktop/dist/main/local-host.js'),
    [path.join(directory, 'state')],
    { stdio: 'inherit', env },
  )
  child.on('message', (message) => {
    if (message.ready) return readyResolve()
    const entry = pending.get(message.id)
    if (!entry) return
    pending.delete(message.id)
    if (message.error) entry.reject(new Error(message.error))
    else entry.resolve(message.result)
  })
  child.once('exit', () => readyReject(new Error('Host exited before ready')))
  return ready
}
async function request(value) {
  const id = String(++nextId)
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject })
    child.postMessage({ id, request: value })
  })
}
async function killHost(graceful) {
  const current = child
  await new Promise((resolve) => {
    current.once('exit', resolve)
    if (graceful) current.postMessage({ stop: true })
    else current.kill()
  })
  child = undefined
}
const timeout = setTimeout(() => {
  console.error('Desktop host smoke test timed out')
  child?.kill()
  app.exit(1)
}, 30_000)
app.whenReady().then(async () => {
  try {
    await launch()
    const repo = await request({ method: 'register', directory: repository })
    assert.equal(repo.path, realpathSync(repository))
    assert.equal((await request({ method: 'repositories' })).length, 1)
    const run = await request({
      method: 'start',
      input: {
        repositoryId: repo.id,
        idempotencyKey: 'host-smoke',
        tasks: [{ name: 'investigate', prompt: 'Inspect the fixture without credentials' }],
      },
    })
    assert.equal(run.status, 'running')
    await killHost(false)
    await launch()
    const snapshot = await request({ method: 'snapshot', runId: run.id })
    assert.equal(snapshot.workflow.id, run.id)
    assert.equal(snapshot.tasks.length, 1)
    await request({ method: 'cancel', runId: run.id })
    const cancelled = await request({ method: 'snapshot', runId: run.id })
    assert.equal(cancelled.workflow.status, 'cancelled')
    assert.equal(cancelled.tasks[0].status, 'cancelled')
    await killHost(true)
    console.log(
      'PASS: Electron utility host boot, IPC, PostgreSQL persistence, crash recovery, cancellation and shutdown',
    )
    clearTimeout(timeout)
    rmSync(directory, { recursive: true, force: true })
    app.exit(0)
  } catch (error) {
    console.error(error)
    clearTimeout(timeout)
    child?.kill()
    app.exit(1)
  }
})
