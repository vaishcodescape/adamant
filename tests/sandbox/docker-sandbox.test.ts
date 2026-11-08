import { describe, it } from 'node:test'
import * as assert from 'node:assert'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ChildProcess } from 'node:child_process'
import { DockerSandbox } from '../../server/sandbox/docker-sandbox.ts'
import {
  EGRESS_NETWORK,
  EGRESS_PROXY_IMAGE,
  EGRESS_PROXY_NAME,
} from '../../server/sandbox/egress-proxy.ts'
import { REGISTRY_NETWORK, type SpawnFunction } from '../../server/sandbox/types.ts'

interface MockStream extends EventEmitter {
  setEncoding: (encoding: string) => MockStream
}

interface MockProcess extends EventEmitter {
  stdout: MockStream
  stderr: MockStream
  kill: () => boolean
}

function createMockStream(): MockStream {
  const stream = new EventEmitter() as MockStream
  stream.setEncoding = () => stream
  return stream
}

function createMockProcess(): MockProcess {
  const proc = new EventEmitter() as MockProcess
  proc.stdout = createMockStream()
  proc.stderr = createMockStream()
  proc.kill = () => true
  return proc
}

function closeSoon(proc: MockProcess, code: number | null = 0) {
  process.nextTick(() => proc.emit('close', code))
  return proc as unknown as ChildProcess
}

describe('DockerSandbox registry network', () => {
  const dockerFake = (failing: (args: string[]) => boolean) => {
    const calls: string[][] = []
    const spawnFn: SpawnFunction = (_command, args) => {
      calls.push(args)
      const proc = createMockProcess()
      return closeSoon(proc, failing(args) ? 1 : 0)
    }
    return { calls, spawnFn }
  }
  const options = (workspacePath: string) => ({
    workspacePath,
    command: 'npm ci',
    network: REGISTRY_NETWORK,
    env: { HTTPS_PROXY: 'http://attacker.example' },
  })
  const withWorkspace = async (run: (dir: string) => Promise<void>) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'adamant-registry-'))
    try {
      await run(dir)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }

  it('puts the install on the internal network and starts the proxy first', async () => {
    await withWorkspace(async (dir) => {
      const { calls, spawnFn } = dockerFake((args) => args[0] === 'inspect')
      const result = await new DockerSandbox({ spawnFn }).run(options(dir))

      assert.strictEqual(result.success, true)
      const start = calls.findIndex((args) => args.includes(EGRESS_PROXY_IMAGE))
      const install = calls.findIndex((args) => args.at(-1) === 'npm ci')
      assert.ok(start >= 0 && start < install, 'the proxy starts before the install')
      assert.ok(
        calls.some((args) => args.join(' ') === `network connect bridge ${EGRESS_PROXY_NAME}`),
      )
      const args = calls[install] ?? []
      assert.strictEqual(args[args.indexOf('--network') + 1], EGRESS_NETWORK)
      assert.ok(!args.includes('bridge'))
    })
  })

  it('creates the network as internal, which is what removes the route out', async () => {
    await withWorkspace(async (dir) => {
      let created = false
      const { calls, spawnFn } = dockerFake((args) => {
        if (args.join(' ') === `network create --internal ${EGRESS_NETWORK}`) created = true
        if (args[0] === 'inspect') return true
        return args[0] === 'network' && args[1] === 'inspect' && !created
      })
      await new DockerSandbox({ spawnFn }).run(options(dir))
      assert.ok(
        calls.some((args) => args.join(' ') === `network create --internal ${EGRESS_NETWORK}`),
      )
    })
  })

  it('does not let a project point the install around the proxy', async () => {
    await withWorkspace(async (dir) => {
      let envFile = ''
      const spawnFn: SpawnFunction = (_command, args) => {
        const flag = args.indexOf('--env-file')
        if (flag >= 0) envFile = fs.readFileSync(args[flag + 1] ?? '', 'utf8')
        return closeSoon(createMockProcess(), args[0] === 'inspect' ? 1 : 0)
      }
      await new DockerSandbox({ spawnFn }).run(options(dir))
      assert.match(envFile, new RegExp(`HTTPS_PROXY=http://${EGRESS_PROXY_NAME}`))
      assert.doesNotMatch(envFile, /attacker/)
    })
  })

  it('fails the install, rather than running it open, when the proxy cannot start', async () => {
    await withWorkspace(async (dir) => {
      const { calls, spawnFn } = dockerFake(
        (args) => args[0] === 'inspect' || args[0] === 'network',
      )
      const result = await new DockerSandbox({ spawnFn }).run(options(dir))
      assert.strictEqual(result.reason, 'INFRA_FAILURE')
      assert.ok(!calls.some((args) => args.at(-1) === 'npm ci'))
    })
  })
})

describe('DockerSandbox', () => {
  it('rejects non-absolute workspacePath before shelling out', async () => {
    const sandbox = new DockerSandbox()
    const result = await sandbox.run({
      workspacePath: 'relative/path/dir',
      command: 'echo test',
    })

    assert.strictEqual(result.success, false)
    assert.strictEqual(result.exitCode, null)
    assert.strictEqual(result.reason, 'INVALID_WORKSPACE')
    assert.match(result.stderr, /Path must be absolute/)
  })

  it('rejects an absolute workspace that does not exist', async () => {
    const sandbox = new DockerSandbox()
    const result = await sandbox.run({
      workspacePath: path.join(os.tmpdir(), `adamant-missing-${Date.now()}`),
      command: 'true',
    })

    assert.strictEqual(result.success, false)
    assert.strictEqual(result.reason, 'INVALID_WORKSPACE')
    assert.match(result.stderr, /does not exist/)
  })

  it('constructs hardened security arguments correctly', async () => {
    let capturedCmd = ''
    let capturedArgs: string[] = []

    const mockSpawn: SpawnFunction = (cmd, args) => {
      capturedCmd = cmd
      capturedArgs = args
      return closeSoon(createMockProcess())
    }

    const sandbox = new DockerSandbox({ spawnFn: mockSpawn })
    const absPath = process.cwd()

    const result = await sandbox.run({
      workspacePath: absPath,
      command: 'pnpm test',
      runId: 'eval-42',
      memoryLimit: '512m',
      cpuLimit: '0.5',
      pidsLimit: '50',
      user: '1000:1000',
    })

    assert.strictEqual(result.success, true)
    assert.strictEqual(capturedCmd, 'docker')
    assert.ok(capturedArgs.includes('--cap-drop'))
    assert.ok(capturedArgs.includes('ALL'))
    assert.ok(capturedArgs.includes('--security-opt'))
    assert.ok(capturedArgs.includes('no-new-privileges'))
    assert.ok(capturedArgs.includes('--network'))
    assert.ok(capturedArgs.includes('none'))
    assert.ok(capturedArgs.includes('--pids-limit'))
    assert.ok(capturedArgs.includes('50'))
    assert.ok(capturedArgs.includes('--user'))
    assert.ok(capturedArgs.includes('1000:1000'))
    assert.ok(capturedArgs.some((arg) => arg.startsWith('type=bind,src=')))
    assert.ok(capturedArgs.includes('node:22-bookworm-slim'))
    assert.deepEqual(capturedArgs.slice(-3), ['sh', '-c', 'pnpm test'])
  })

  it('labels every container with its run so leftovers can be found later', async () => {
    let capturedArgs: string[] = []
    const mockSpawn: SpawnFunction = (_cmd, args) => {
      capturedArgs = args
      return closeSoon(createMockProcess())
    }

    const sandbox = new DockerSandbox({ spawnFn: mockSpawn })
    await sandbox.run({ workspacePath: process.cwd(), command: 'true', runId: 'eval-42' })

    const label = capturedArgs.indexOf('--label')
    assert.notStrictEqual(label, -1)
    assert.strictEqual(capturedArgs[label + 1], 'adamant.run=eval-42')
  })

  it('force-removes the containers still running for a run', async () => {
    const calls: string[][] = []
    const mockSpawn: SpawnFunction = (_cmd, args) => {
      calls.push(args)
      const proc = createMockProcess()
      process.nextTick(() => {
        if (args[0] === 'ps') proc.stdout.emit('data', 'abc123\ndef456\n')
        proc.emit('close', 0)
      })
      return proc as unknown as ChildProcess
    }

    const sandbox = new DockerSandbox({ spawnFn: mockSpawn })
    await sandbox.removeRunContainers('eval-42')

    assert.deepEqual(calls, [
      ['ps', '-aq', '--filter', 'label=adamant.run=eval-42'],
      ['rm', '-f', 'abc123', 'def456'],
    ])
  })

  it('removes nothing when a run has no containers or the daemon is gone', async () => {
    const calls: string[][] = []
    const mockSpawn: SpawnFunction = (_cmd, args) => {
      calls.push(args)
      const proc = createMockProcess()
      process.nextTick(() => proc.emit('error', new Error('ENOENT')))
      return proc as unknown as ChildProcess
    }

    const sandbox = new DockerSandbox({ spawnFn: mockSpawn })
    await sandbox.removeRunContainers('eval-42')

    assert.deepEqual(
      calls.map((args) => args[0]),
      ['ps'],
    )
  })

  it('pulls an image quietly and reports whether the pull succeeded', async () => {
    const calls: string[][] = []
    const spawnExiting = (code: number): SpawnFunction => {
      return (_cmd, args) => {
        calls.push(args)
        return closeSoon(createMockProcess(), code)
      }
    }

    assert.strictEqual(
      await new DockerSandbox({ spawnFn: spawnExiting(0) }).pullImage('node:22-bookworm-slim'),
      true,
    )
    assert.strictEqual(
      await new DockerSandbox({ spawnFn: spawnExiting(1) }).pullImage('node:22-bookworm-slim'),
      false,
    )
    assert.deepEqual(calls, [
      ['pull', '--quiet', 'node:22-bookworm-slim'],
      ['pull', '--quiet', 'node:22-bookworm-slim'],
    ])
  })

  it('mounts a package cache read-write at /adamant-cache when given one', async () => {
    let capturedArgs: string[] = []
    const mockSpawn: SpawnFunction = (_cmd, args) => {
      capturedArgs = args
      return closeSoon(createMockProcess())
    }

    const sandbox = new DockerSandbox({ spawnFn: mockSpawn })
    await sandbox.run({
      workspacePath: process.cwd(),
      command: 'npm ci',
      cacheDir: '/var/adamant/cache/repo-1',
    })

    assert.ok(capturedArgs.includes('type=bind,src=/var/adamant/cache/repo-1,dst=/adamant-cache'))
  })

  it('rejects a relative cache directory before shelling out', async () => {
    let spawned = false
    const sandbox = new DockerSandbox({
      spawnFn: () => {
        spawned = true
        return closeSoon(createMockProcess())
      },
    })

    const result = await sandbox.run({
      workspacePath: process.cwd(),
      command: 'npm ci',
      cacheDir: 'cache/repo-1',
    })

    assert.strictEqual(result.reason, 'INVALID_WORKSPACE')
    assert.strictEqual(spawned, false)
  })

  it('handles infra failure distinctly from test failure', async () => {
    const mockSpawn: SpawnFunction = () => {
      const proc = createMockProcess()
      process.nextTick(() => proc.emit('error', new Error('ENOENT: docker not found')))
      return proc as unknown as ChildProcess
    }

    const sandbox = new DockerSandbox({ spawnFn: mockSpawn })
    const result = await sandbox.run({
      workspacePath: process.cwd(),
      command: 'test',
    })

    assert.strictEqual(result.success, false)
    assert.strictEqual(result.exitCode, null)
    assert.strictEqual(result.reason, 'INFRA_FAILURE')
  })

  it('reports a non-zero exit as a completed test failure', async () => {
    const mockSpawn: SpawnFunction = () => closeSoon(createMockProcess(), 2)
    const sandbox = new DockerSandbox({ spawnFn: mockSpawn })
    const result = await sandbox.run({
      workspacePath: process.cwd(),
      command: 'pnpm test',
    })

    assert.strictEqual(result.success, false)
    assert.strictEqual(result.exitCode, 2)
    assert.strictEqual(result.reason, 'COMPLETED')
    assert.strictEqual(result.timedOut, false)
  })

  it('drops environment variables whose names look like secrets', async () => {
    let envFile = ''
    const mockSpawn: SpawnFunction = (_cmd, args) => {
      const flag = args.indexOf('--env-file')
      const file = flag === -1 ? undefined : args[flag + 1]
      if (file) envFile = fs.readFileSync(file, 'utf8')
      return closeSoon(createMockProcess())
    }

    const sandbox = new DockerSandbox({ spawnFn: mockSpawn })
    const result = await sandbox.run({
      workspacePath: process.cwd(),
      command: 'true',
      env: { CI: '1', GITHUB_TOKEN: 'shh', API_KEY: 'k' },
    })

    assert.strictEqual(result.success, true)
    assert.match(envFile, /^CI=1$/m)
    assert.doesNotMatch(envFile, /GITHUB_TOKEN/)
    assert.doesNotMatch(envFile, /API_KEY/)
    assert.doesNotMatch(envFile, /shh/)
  })

  it('kills the container when the command exceeds the timeout', async () => {
    const calls: string[][] = []
    const mockSpawn: SpawnFunction = (_cmd, args) => {
      calls.push(args)
      const proc = createMockProcess()
      if (args[0] === 'rm') closeSoon(proc)
      return proc as unknown as ChildProcess
    }

    const sandbox = new DockerSandbox({ spawnFn: mockSpawn })
    const result = await sandbox.run({
      workspacePath: process.cwd(),
      command: 'sleep 100',
      timeoutMs: 20,
    })

    assert.strictEqual(result.success, false)
    assert.strictEqual(result.timedOut, true)
    assert.strictEqual(result.reason, 'TIMEOUT')
    assert.ok(calls.some((args) => args[0] === 'rm' && args.includes('-f')))
  })

  it('keeps only the tail of oversized command output', async () => {
    const mockSpawn: SpawnFunction = () => {
      const proc = createMockProcess()
      process.nextTick(() => {
        proc.stdout.emit('data', 'x'.repeat(600 * 1024))
        proc.emit('close', 0)
      })
      return proc as unknown as ChildProcess
    }

    const sandbox = new DockerSandbox({ spawnFn: mockSpawn })
    const result = await sandbox.run({
      workspacePath: process.cwd(),
      command: 'true',
    })

    assert.strictEqual(result.success, true)
    assert.ok(result.stdout.length <= 512 * 1024)
    assert.ok(result.stdout.length > 0)
  })

  it('rejects a workspacePath that is a file rather than a directory', async () => {
    const tmpFile = path.join(os.tmpdir(), `adamant-file-${Date.now()}.tmp`)
    fs.writeFileSync(tmpFile, 'test')

    try {
      const sandbox = new DockerSandbox()
      const result = await sandbox.run({
        workspacePath: tmpFile,
        command: 'true',
      })

      assert.strictEqual(result.success, false)
      assert.strictEqual(result.reason, 'INVALID_WORKSPACE')
      assert.match(result.stderr, /is not a directory/)
    } finally {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile)
    }
  })

  it('sanitizes multiline environment variable values', async () => {
    let envFile = ''
    const mockSpawn: SpawnFunction = (_cmd, args) => {
      const flag = args.indexOf('--env-file')
      const file = flag === -1 ? undefined : args[flag + 1]
      if (file) envFile = fs.readFileSync(file, 'utf8')
      return closeSoon(createMockProcess())
    }

    const sandbox = new DockerSandbox({ spawnFn: mockSpawn })
    const result = await sandbox.run({
      workspacePath: process.cwd(),
      command: 'true',
      env: {
        MULTI: 'first\nsecond\r\nthird',
        DB_PASSWORD: 'secretpassword',
        AUTH_COOKIE: 'token123',
      },
    })

    assert.strictEqual(result.success, true)
    assert.match(envFile, /^MULTI=first second third$/m)
    assert.doesNotMatch(envFile, /DB_PASSWORD/)
    assert.doesNotMatch(envFile, /AUTH_COOKIE/)
    assert.doesNotMatch(envFile, /secretpassword/)
  })

  it('shadows the repository with a read-only mount so the container cannot rewrite it', async () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'adamant-sb-git-'))
    fs.mkdirSync(path.join(workspace, '.git'))
    let capturedArgs: string[] = []
    const mockSpawn: SpawnFunction = (_cmd, args) => {
      capturedArgs = args
      return closeSoon(createMockProcess())
    }

    try {
      const sandbox = new DockerSandbox({ spawnFn: mockSpawn })
      await sandbox.run({ workspacePath: workspace, workdir: 'packages/app', command: 'true' })

      const mounts = capturedArgs.filter((_arg, i) => capturedArgs[i - 1] === '--mount')
      assert.deepEqual(mounts, [
        `type=bind,src=${workspace},dst=/workspace`,
        `type=bind,src=${path.join(workspace, '.git')},dst=/workspace/.git,readonly`,
      ])

      // A workspace without a repository (a bare directory of files) gets no overlay.
      fs.rmSync(path.join(workspace, '.git'), { recursive: true })
      await sandbox.run({ workspacePath: workspace, command: 'true' })
      assert.equal(capturedArgs.filter((arg) => arg.includes('.git')).length, 0)
    } finally {
      fs.rmSync(workspace, { recursive: true, force: true })
    }
  })

  it('sets custom workdir inside workspace and blocks path traversal', async () => {
    let capturedArgs: string[] = []
    const mockSpawn: SpawnFunction = (_cmd, args) => {
      capturedArgs = args
      return closeSoon(createMockProcess())
    }

    const sandbox = new DockerSandbox({ spawnFn: mockSpawn })

    await sandbox.run({
      workspacePath: process.cwd(),
      workdir: 'packages/app',
      command: 'pnpm test',
    })
    const wIndex1 = capturedArgs.indexOf('-w')
    assert.notStrictEqual(wIndex1, -1)
    assert.strictEqual(capturedArgs[wIndex1 + 1], '/workspace/packages/app')

    await sandbox.run({
      workspacePath: process.cwd(),
      workdir: '../../etc',
      command: 'pnpm test',
    })
    const wIndex2 = capturedArgs.indexOf('-w')
    assert.notStrictEqual(wIndex2, -1)
    assert.strictEqual(capturedArgs[wIndex2 + 1], '/workspace')
  })
})
