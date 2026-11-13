import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { stdioTool, ToolSession } from '../../server/agent/tool-session.ts'

const ECHO = `let buf = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buf += chunk
  let nl = buf.indexOf('\\n')
  while (nl >= 0) {
    const line = buf.slice(0, nl)
    buf = buf.slice(nl + 1)
    const msg = JSON.parse(line)
    const output = process.env.DATABASE_URL === undefined ? String(msg.input).toUpperCase() : 'present'
    process.stdout.write(JSON.stringify({ id: msg.id, output }) + '\\n')
    nl = buf.indexOf('\\n')
  }
})
`

const HELD = `import { writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
writeFileSync(process.argv[2], String(process.pid))
const grand = spawn(process.execPath, [process.argv[3], process.argv[4]], { stdio: 'ignore' })
writeFileSync(process.argv[2] + '.grand', String(grand.pid))
process.stdin.resume()
`

const GRAND = `import { writeFileSync } from 'node:fs'
writeFileSync(process.argv[2], 'up')
setInterval(() => {}, 1000)
`

/** `pid pgid stat command` of a process, for a failure message. */
function processState(pid: number): string {
  try {
    return execFileSync('ps', ['-o', 'pid=,pgid=,stat=,command=', '-p', String(pid)])
      .toString()
      .trim()
  } catch {
    return `${String(pid)} (ps could not read it)`
  }
}

/**
 * Running, not merely present: a helper orphaned by its tool's exit is reaped by init, and until
 * then `kill(pid, 0)` still finds it although it has already exited.
 */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
  } catch {
    return false
  }
  if (process.platform === 'win32') return true
  try {
    return !execFileSync('ps', ['-o', 'stat=', '-p', String(pid)])
      .toString()
      .trim()
      .startsWith('Z')
  } catch {
    return false
  }
}

async function waitFor(file: string): Promise<string> {
  const deadline = Date.now() + 8_000
  while (Date.now() < deadline) {
    const text = await readFile(file, 'utf8').catch(() => '')
    if (text.trim() !== '') return text.trim()
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error(`Timed out waiting for ${file}`)
}

describe('tool session', () => {
  it('starts a registered tool, uses it, and closes it and the helpers it spawned', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'adamant-tool-'))
    const previous = process.env.DATABASE_URL
    process.env.DATABASE_URL = 'postgres://secret'
    try {
      const echo = path.join(root, 'echo.mjs')
      const held = path.join(root, 'held.mjs')
      const grand = path.join(root, 'grand.mjs')
      const pidFile = path.join(root, 'pid')
      const grandMarker = path.join(root, 'grand-up')
      await writeFile(echo, ECHO)
      await writeFile(held, HELD)
      await writeFile(grand, GRAND)
      const session = new ToolSession([
        stdioTool({
          name: 'echo',
          description: 'Echo',
          command: process.execPath,
          args: [echo],
          cwd: root,
        }),
        stdioTool({
          name: 'held',
          description: 'Holds a helper',
          command: process.execPath,
          args: [held, pidFile, grand, grandMarker],
          cwd: root,
        }),
      ])
      assert.equal(await session.start('echo', new AbortController().signal), 'started')
      assert.equal(await session.start('echo', new AbortController().signal), 'already running')
      assert.equal(await session.call('echo', 'hello', new AbortController().signal), 'HELLO')
      assert.equal(await session.close('echo'), 'closed')
      assert.equal(await session.close('echo'), 'already closed')
      await assert.rejects(
        session.call('echo', 'again', new AbortController().signal),
        /not running/,
      )
      await assert.rejects(session.start('shell', new AbortController().signal), /not available/)

      await session.start('held', new AbortController().signal)
      const parent = Number(await waitFor(pidFile))
      const child = Number(await waitFor(`${pidFile}.grand`))
      await waitFor(grandMarker)
      assert.equal(alive(parent), true)
      assert.equal(alive(child), true)
      assert.equal(await session.close('held'), 'closed')
      assert.equal(alive(parent), false)
      if (process.platform !== 'win32')
        // Rare under a loaded full run; the message says which process survived and how.
        assert.equal(
          alive(child),
          false,
          `helper still running: ${processState(child)} (tool ${String(parent)})`,
        )
    } finally {
      if (previous === undefined) delete process.env.DATABASE_URL
      else process.env.DATABASE_URL = previous
      await rm(root, { recursive: true, force: true })
    }
  })

  it('closes a tool the caller left running, and a call that is aborted', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'adamant-tool-abort-'))
    try {
      const held = path.join(root, 'held.mjs')
      const grand = path.join(root, 'grand.mjs')
      const pidFile = path.join(root, 'pid')
      await writeFile(held, HELD)
      await writeFile(grand, GRAND)
      const session = new ToolSession([
        stdioTool({
          name: 'held',
          description: 'Holds',
          command: process.execPath,
          args: [held, pidFile, grand, path.join(root, 'up')],
          cwd: root,
        }),
      ])
      const controller = new AbortController()
      await session.start('held', controller.signal)
      const pid = Number(await waitFor(pidFile))
      const pending = session.call('held', 'wait', controller.signal)
      controller.abort(new Error('Stopped'))
      await assert.rejects(pending, /Stopped/)
      await session.closeAll()
      assert.equal(alive(pid), false)
      await assert.rejects(session.call('held', 'x', new AbortController().signal), /not running/)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('refuses a duplicate or unnamed catalog', () => {
    const tool = stdioTool({ name: 'echo', description: 'Echo', command: 'node', cwd: tmpdir() })
    assert.throws(() => new ToolSession([tool, tool]), /Duplicate tool/)
    assert.throws(() => new ToolSession([{ ...tool, name: 'Bad Name' }]), /Invalid tool name/)
  })
})
