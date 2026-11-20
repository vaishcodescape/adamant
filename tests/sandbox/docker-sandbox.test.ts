import { describe, it } from 'node:test'
import * as assert from 'node:assert'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ChildProcess } from 'node:child_process'
import { DockerSandbox } from '../../server/sandbox/docker-sandbox.ts'
import type { SpawnFunction } from '../../server/sandbox/types.ts'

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

    assert.ok(
      capturedArgs.includes(
        `type=bind,src=${path.resolve('/var/adamant/cache/repo-1')},dst=/adamant-cache`,
      ),
    )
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

  it('reports an unreachable docker daemon as an infra failure, not a failed candidate', async () => {
    const mockSpawn: SpawnFunction = () => {
      const proc = createMockProcess()
      process.nextTick(() => {
        proc.stderr.emit(
          'data',
          'failed to connect to the docker API at unix:///x/docker.sock; check if the daemon is running',
        )
        proc.emit('close', 1)
      })
      return proc as unknown as ChildProcess
    }
    const sandbox = new DockerSandbox({ spawnFn: mockSpawn })
    const result = await sandbox.run({ workspacePath: process.cwd(), command: 'test' })

    assert.strictEqual(result.success, false)
    assert.strictEqual(result.reason, 'INFRA_FAILURE')
  })

  it('reports an image that could not be pulled as an infra failure, not a failed candidate', async () => {
    const mockSpawn: SpawnFunction = () => {
      const proc = createMockProcess()
      process.nextTick(() => {
        proc.stderr.emit(
          'data',
          'Unable to find image \'python:3.14-slim\' locally\ndocker: error getting credentials - err: exec: "docker-credential-desktop": executable file not found in $PATH, out: ``',
        )
        proc.emit('close', 127)
      })
      return proc as unknown as ChildProcess
    }
    const sandbox = new DockerSandbox({ spawnFn: mockSpawn })
    const result = await sandbox.run({ workspacePath: process.cwd(), command: 'pytest' })

    assert.strictEqual(result.success, false)
    assert.strictEqual(result.reason, 'INFRA_FAILURE')
  })

  it('keeps a failing test that printed output a completed failure, whatever its stderr says', async () => {
    const mockSpawn: SpawnFunction = () => {
      const proc = createMockProcess()
      process.nextTick(() => {
        proc.stdout.emit('data', '1 failed\n')
        proc.stderr.emit('data', 'Error response from daemon: quoted by a test fixture\n')
        proc.emit('close', 1)
      })
      return proc as unknown as ChildProcess
    }
    const sandbox = new DockerSandbox({ spawnFn: mockSpawn })
    const result = await sandbox.run({ workspacePath: process.cwd(), command: 'pytest' })

    assert.strictEqual(result.reason, 'COMPLETED')
  })

  it('says why no container can run before a heal pays for a repair', async () => {
    // Each call is answered by the first rule matching its arguments.
    const scripted =
      (rules: [string, number, string?][]): SpawnFunction =>
      (_cmd, args) => {
        const proc = createMockProcess()
        const [, code, stderr] = rules.find(([prefix]) => args.join(' ').startsWith(prefix)) ?? [
          '',
          0,
        ]
        process.nextTick(() => {
          if (stderr) proc.stderr.emit('data', stderr)
          proc.emit('close', code)
        })
        return proc as unknown as ChildProcess
      }

    const down = new DockerSandbox({
      spawnFn: scripted([
        ['version', 1],
        ['desktop start', 1],
        // The platform launcher (`open`, `systemctl`) is not docker, so it matches nothing above.
        ['', 1],
      ]),
    })
    assert.match((await down.unavailable('node:22')) ?? '', /Docker is not running/)

    const calls: string[] = []
    let versions = 0
    const started = new DockerSandbox({
      spawnFn: (command, args) => {
        calls.push([command, ...args].join(' '))
        const proc = createMockProcess()
        const line = args.join(' ')
        let code = 0
        if (line.startsWith('version')) {
          versions += 1
          code = versions === 1 ? 1 : 0
        }
        process.nextTick(() => proc.emit('close', code))
        return proc as unknown as ChildProcess
      },
    })
    assert.strictEqual(await started.unavailable('node:22'), null)
    assert.ok(calls.some((call) => call === 'docker desktop start'))
    // The app launcher runs beside desktop start, so a hung plugin does not delay the boot.
    assert.equal(calls.filter((call) => call.startsWith('docker version')).length, 2)

    // The desktop plugin is missing: the platform launcher starts Docker, then the image check runs.
    const launched: string[] = []
    let seenVersion = 0
    const viaLauncher = new DockerSandbox({
      spawnFn: (command, args) => {
        launched.push([command, ...args].join(' '))
        const proc = createMockProcess()
        const line = [command, ...args].join(' ')
        let code = 0
        if (line.startsWith('docker version')) {
          seenVersion += 1
          code = seenVersion === 1 ? 1 : 0
        } else if (line === 'docker desktop start') {
          code = 1
        }
        process.nextTick(() => proc.emit('close', code))
        return proc as unknown as ChildProcess
      },
    })
    if (process.platform === 'darwin' || process.platform === 'linux') {
      assert.strictEqual(await viaLauncher.unavailable('node:22'), null)
      const opener =
        process.platform === 'darwin' ? 'open -a Docker' : 'systemctl --user start docker-desktop'
      assert.ok(launched.includes(opener))
    } else {
      assert.match((await viaLauncher.unavailable('node:22')) ?? '', /Docker is not running/)
    }

    const stuck = new DockerSandbox({
      daemonPollMs: 5,
      daemonWaitMs: 40,
      spawnFn: scripted([
        ['version', 1],
        ['desktop start', 0],
      ]),
    })
    assert.match((await stuck.unavailable('node:22')) ?? '', /Docker is not running/)

    if (process.platform === 'darwin' || process.platform === 'linux') {
      let engine = false
      const openedAt = Date.now()
      const hung = new DockerSandbox({
        daemonPollMs: 5,
        daemonWaitMs: 1_000,
        spawnFn: (command, args) => {
          const proc = createMockProcess()
          const line = [command, ...args].join(' ')
          if (line === 'docker desktop start') {
            // Still starting long after the app launch has brought the engine up.
            setTimeout(() => proc.emit('close', 1), 400)
          } else if (line.startsWith('docker version')) {
            process.nextTick(() => proc.emit('close', engine ? 0 : 1))
          } else if (command !== 'docker') {
            engine = true
            process.nextTick(() => proc.emit('close', 0))
          } else {
            process.nextTick(() => proc.emit('close', 0))
          }
          return proc as unknown as ChildProcess
        },
      })
      assert.strictEqual(await hung.unavailable('node:22'), null)
      assert.ok(Date.now() - openedAt < 300)
    }

    const present = new DockerSandbox({ spawnFn: scripted([['image inspect', 0]]) })
    assert.strictEqual(await present.unavailable('node:22'), null)

    const pulls = new DockerSandbox({ spawnFn: scripted([['image inspect', 1]]) })
    assert.strictEqual(await pulls.unavailable('node:22'), null)

    const helper = new DockerSandbox({
      spawnFn: scripted([
        ['image inspect', 1],
        [
          'pull',
          1,
          'error getting credentials - err: exec: "docker-credential-desktop": executable file not found in $PATH',
        ],
      ]),
    })
    assert.match(
      (await helper.unavailable('python:3.14-slim')) ?? '',
      /python:3\.14-slim: docker-credential-desktop is not on the worker's PATH/,
    )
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

  it('mounts workspace readonly when readOnlyWorkspace is set', async () => {
    let capturedArgs: string[] = []
    const mockSpawn: SpawnFunction = (_cmd, args) => {
      capturedArgs = args
      return closeSoon(createMockProcess())
    }
    const sandbox = new DockerSandbox({ spawnFn: mockSpawn })
    await sandbox.run({
      workspacePath: process.cwd(),
      command: 'true',
      readOnlyWorkspace: true,
    })
    const wsMount = capturedArgs.find((arg) => arg.includes('dst=/workspace'))
    assert.strictEqual(wsMount, `type=bind,src=${process.cwd()},dst=/workspace,readonly`)
  })

  it('mounts cache readonly when readOnlyCache is set', async () => {
    const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adamant-cache-test-'))
    let capturedArgs: string[] = []
    const mockSpawn: SpawnFunction = (_cmd, args) => {
      capturedArgs = args
      return closeSoon(createMockProcess())
    }
    try {
      const sandbox = new DockerSandbox({ spawnFn: mockSpawn })
      await sandbox.run({
        workspacePath: process.cwd(),
        command: 'true',
        cacheDir,
        readOnlyCache: true,
      })
      const cacheMount = capturedArgs.find((arg) => arg.includes('dst=/adamant-cache'))
      assert.strictEqual(cacheMount, `type=bind,src=${cacheDir},dst=/adamant-cache,readonly`)
    } finally {
      fs.rmSync(cacheDir, { recursive: true, force: true })
    }
  })

  it('validates containerName and networkContainer identifiers', async () => {
    const sandbox = new DockerSandbox()
    const badNameResult = await sandbox.run({
      workspacePath: process.cwd(),
      command: 'true',
      containerName: 'bad;injection',
    })
    assert.strictEqual(badNameResult.reason, 'INVALID_ARGUMENT')

    const badNetResult = await sandbox.run({
      workspacePath: process.cwd(),
      command: 'true',
      networkContainer: '--privileged',
    })
    assert.strictEqual(badNetResult.reason, 'INVALID_ARGUMENT')

    let capturedArgs: string[] = []
    const mockSpawn: SpawnFunction = (_cmd, args) => {
      capturedArgs = args
      return closeSoon(createMockProcess())
    }
    const validSandbox = new DockerSandbox({ spawnFn: mockSpawn })
    await validSandbox.run({
      workspacePath: process.cwd(),
      command: 'true',
      containerName: 'adamant-app-run1-12345',
      networkContainer: 'adamant-target-container',
    })
    assert.ok(capturedArgs.includes('adamant-app-run1-12345'))
    assert.ok(capturedArgs.includes('container:adamant-target-container'))
  })

  it('validates and enforces extraMounts security boundaries', async () => {
    const sandbox = new DockerSandbox()
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adamant-extra-test-'))

    try {
      // 1. Rejects unapproved container destination
      const unapprovedRes = await sandbox.run({
        workspacePath: process.cwd(),
        command: 'true',
        extraMounts: [{ hostPath: tempDir, containerPath: '/etc/shadow' }],
      })
      assert.strictEqual(unapprovedRes.reason, 'INVALID_MOUNT')
      assert.match(unapprovedRes.stderr, /Unapproved container mount destination/)

      // 2. Rejects writable canary mount
      const writableCanary = await sandbox.run({
        workspacePath: process.cwd(),
        command: 'true',
        extraMounts: [{ hostPath: tempDir, containerPath: '/adamant-canary', readonly: false }],
      })
      assert.strictEqual(writableCanary.reason, 'INVALID_MOUNT')
      assert.match(writableCanary.stderr, /must be readonly/)

      // 3. Rejects duplicate/collision destination
      const collisionRes = await sandbox.run({
        workspacePath: process.cwd(),
        command: 'true',
        extraMounts: [{ hostPath: tempDir, containerPath: '/workspace' }],
      })
      assert.strictEqual(collisionRes.reason, 'INVALID_MOUNT')
      assert.match(collisionRes.stderr, /Mount collision/)

      // 4. Accepts valid canary mount within temp root
      let capturedArgs: string[] = []
      const mockSpawn: SpawnFunction = (_cmd, args) => {
        capturedArgs = args
        return closeSoon(createMockProcess())
      }
      const validSandbox = new DockerSandbox({ spawnFn: mockSpawn })
      const realTemp = fs.realpathSync(tempDir)
      await validSandbox.run({
        workspacePath: process.cwd(),
        command: 'true',
        extraMounts: [{ hostPath: tempDir, containerPath: '/adamant-canary', readonly: true }],
      })
      const canaryMount = capturedArgs.find((arg) => arg.includes('dst=/adamant-canary'))
      assert.strictEqual(canaryMount, `type=bind,src=${realTemp},dst=/adamant-canary,readonly`)
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true })
    }
  })

  it('passes -d instead of --rm when detached is true', async () => {
    let capturedArgs: string[] = []
    const mockSpawn: SpawnFunction = (_cmd, args) => {
      capturedArgs = args
      return closeSoon(createMockProcess())
    }
    const sandbox = new DockerSandbox({ spawnFn: mockSpawn })
    await sandbox.run({
      workspacePath: process.cwd(),
      command: 'npm start',
      detached: true,
    })

    assert.strictEqual(capturedArgs[0], 'run')
    assert.strictEqual(capturedArgs[1], '-d')
    assert.ok(!capturedArgs.includes('--rm'))
  })
})
