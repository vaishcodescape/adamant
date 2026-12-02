import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { describe, it } from 'node:test'
import {
  createDockerSandboxProvider,
  evictStaleCaches,
  warmSandboxImage,
} from '../../server/worker/sandbox-provider.ts'
import {
  NO_FAILED_CHECKS,
  type FailedChecks,
  type FailedCommand,
} from '../../server/worker/failed-steps.ts'
import type { SandboxExecutionOptions, SandboxResult } from '../../server/sandbox/types.ts'

const ok: SandboxResult = {
  success: true,
  exitCode: 0,
  stdout: 'ok 1\nok 2',
  stderr: '',
  timedOut: false,
  durationMs: 10,
  reason: 'COMPLETED',
}

function fakeDocker(results: readonly SandboxResult[]) {
  const seen: SandboxExecutionOptions[] = []
  let index = 0
  const sandbox = {
    run: async (options: SandboxExecutionOptions) => {
      seen.push(options)
      return results[Math.min(index++, results.length - 1)] ?? ok
    },
  }
  return { seen, sandbox }
}

const provider = (
  results: readonly SandboxResult[],
  overrides: {
    installCommand?: string
    workdir?: string
    cacheDir?: string
    env?: Record<string, string>
  } = {},
) => {
  const { seen, sandbox } = fakeDocker(results)
  return {
    seen,
    provider: createDockerSandboxProvider({
      runId: 'run-1',
      workspacePath: '/tmp/adamant/run-1',
      installCommand: 'npm ci',
      testCommand: 'npm test',
      sandbox,
      ...overrides,
    }),
  }
}

describe('sandbox provider failed CI steps', () => {
  const lint: FailedCommand = {
    script: 'npm run lint',
    command: "bash -e -c 'npm run lint'",
    workdir: 'web',
  }
  const checking = (results: readonly SandboxResult[], checks: Partial<FailedChecks>) => {
    const { seen, sandbox } = fakeDocker(results)
    let loads = 0
    return {
      seen,
      loads: () => loads,
      provider: createDockerSandboxProvider({
        runId: 'run-1',
        workspacePath: '/tmp/adamant/run-1',
        installCommand: 'npm ci',
        testCommand: 'npm test',
        sandbox,
        failedChecks: async () => {
          loads += 1
          return { ...NO_FAILED_CHECKS, ...checks }
        },
      }),
    }
  }
  const attempt = { attemptNumber: 1, candidateHash: 'hash' }
  const failing: SandboxResult = { ...ok, success: false, exitCode: 1, stdout: 'lint: no-undef' }

  it('runs the failed step in its own folder, with no network, before the tests', async () => {
    const { seen, provider: sandbox } = checking([ok, ok, ok], { commands: [lint] })

    const outcome = await sandbox.runValidation(attempt)

    assert.equal(outcome.verdict, 'pass')
    assert.equal(seen.length, 2, 'the failed step and the suite share one container')
    assert.equal(seen[0]?.command, 'npm ci')
    assert.equal(seen[0]?.network, 'bridge')
    const script = seen[1]?.command ?? ''
    assert.match(script, /npm run lint/)
    assert.match(script, /npm test/)
    // The directory change stays inside the failed step. The suite runs at the checkout root.
    assert.match(script, /\(cd 'web' && bash -e -c 'npm run lint'\)/)
    assert.match(script, /\(npm test\)/)
    assert.equal(script.includes("cd 'web' && ("), false)
    assert.equal(seen[1]?.network, 'none')
    assert.deepEqual(outcome.commands, ['npm ci', 'npm run lint', 'npm test'])
  })

  it('fails a patch whose tests would pass while the failed step still fails', async () => {
    const { seen, provider: sandbox } = checking([ok, failing, ok], { commands: [lint] })

    const outcome = await sandbox.runValidation(attempt)

    assert.equal(outcome.verdict, 'fail')
    assert.match(outcome.output, /no-undef/)
    assert.equal(seen.length, 2, 'the suite does not run once the step has failed')
    assert.deepEqual(outcome.commands, ['npm ci', 'npm run lint'])
  })

  it('does not run the test command twice when it is the step that failed', async () => {
    const same = { script: 'npm test', command: "bash -e -c 'npm test'", workdir: '.' }
    const { seen, provider: sandbox } = checking([ok, ok], { commands: [same] })

    await sandbox.runValidation(attempt)

    assert.deepEqual(
      seen.map((call) => call.command),
      ['npm ci', 'npm test'],
    )
  })

  it('still runs the same command when the step ran it in another folder', async () => {
    const elsewhere = { script: 'npm test', command: "bash -e -c 'npm test'", workdir: 'web' }
    const { seen, provider: sandbox } = checking([ok, ok, ok], { commands: [elsewhere] })

    await sandbox.runValidation(attempt)

    assert.equal(seen.length, 2, 'the other folder and the suite share one container')
  })

  it('never passes while a failed step could not be run', async () => {
    const { seen, provider: sandbox } = checking([ok, ok], {
      blocked: ['CI step "Deploy" in job "ship" needs CI secrets'],
    })

    const outcome = await sandbox.runValidation(attempt)

    assert.equal(outcome.verdict, 'error')
    assert.match(outcome.output, /needs CI secrets/)
    assert.equal(seen.length, 1, 'only the install ran')
  })

  it('looks the steps up once across candidates', async () => {
    const { loads, provider: sandbox } = checking([ok], { commands: [lint] })

    await sandbox.runValidation(attempt)
    await sandbox.runValidation({ ...attempt, attemptNumber: 2 })

    assert.equal(loads(), 1)
  })
})

describe('sandbox provider', () => {
  it('installs with a network and runs the tests with none', async () => {
    const { seen, provider: sandbox } = provider([ok, ok])

    const outcome = await sandbox.runValidation({ attemptNumber: 1, candidateHash: 'hash' })

    assert.equal(outcome.verdict, 'pass')
    assert.deepEqual(
      seen.map((call) => [call.command, call.network]),
      [
        ['npm ci', 'bridge'],
        ['npm test', 'none'],
      ],
    )
    assert.deepEqual(outcome.commands, ['npm ci', 'npm test'])
  })

  it('sets the configured environment on both the install and the tests', async () => {
    const { seen, provider: sandbox } = provider([ok, ok], { env: { CI: 'true' } })

    await sandbox.runValidation({ attemptNumber: 1, candidateHash: 'hash' })

    assert.deepEqual(
      seen.map((call) => call.env?.CI),
      ['true', 'true'],
    )
  })

  it('skips the install step when none is configured', async () => {
    const { seen, provider: sandbox } = provider([ok], { installCommand: '' })

    const outcome = await sandbox.runValidation({ attemptNumber: 1, candidateHash: 'hash' })

    assert.deepEqual(
      seen.map((call) => call.command),
      ['npm test'],
    )
    assert.deepEqual(outcome.commands, ['npm test'])
  })

  it('reports a non-zero test exit as a fail with its output', async () => {
    const { provider: sandbox } = provider([
      ok,
      { ...ok, success: false, exitCode: 1, stdout: 'not ok 1 - sum', stderr: 'failed' },
    ])

    const outcome = await sandbox.runValidation({ attemptNumber: 1, candidateHash: 'hash' })

    assert.equal(outcome.verdict, 'fail')
    assert.equal(outcome.exitCode, 1)
    assert.match(outcome.output, /not ok 1 - sum/)
    assert.match(outcome.output, /failed/)
  })

  it('reports a timeout as its own verdict, not as a pass', async () => {
    const { provider: sandbox } = provider([
      ok,
      { ...ok, success: false, exitCode: null, timedOut: true, reason: 'TIMEOUT' },
    ])

    const outcome = await sandbox.runValidation({ attemptNumber: 1, candidateHash: 'hash' })

    assert.equal(outcome.verdict, 'timeout')
    assert.equal(outcome.exitCode, undefined)
  })

  it('separates an infra failure from a test failure', async () => {
    const { provider: sandbox } = provider([
      ok,
      { ...ok, success: false, exitCode: null, reason: 'INFRA_FAILURE', error: 'no docker' },
    ])

    const outcome = await sandbox.runValidation({ attemptNumber: 1, candidateHash: 'hash' })

    assert.equal(outcome.verdict, 'error')
  })

  it('does not run the tests when install fails', async () => {
    const { seen, provider: sandbox } = provider([
      { ...ok, success: false, exitCode: 1, stderr: 'ERR lockfile' },
    ])

    const outcome = await sandbox.runValidation({ attemptNumber: 1, candidateHash: 'hash' })

    assert.equal(seen.length, 1)
    assert.equal(outcome.verdict, 'fail')
    assert.match(outcome.output, /ERR lockfile/)
  })

  it('bounds the output it hands back to the model', async () => {
    const { provider: sandbox } = provider([ok, { ...ok, stdout: 'x'.repeat(100_000) }])

    const outcome = await sandbox.runValidation({ attemptNumber: 1, candidateHash: 'hash' })

    assert.ok(outcome.output.length <= 16_000)
  })

  it('removes the container a dead worker left for this run before starting its own', async () => {
    const events: string[] = []
    const sandbox = {
      run: async (options: SandboxExecutionOptions) => {
        events.push(`run ${options.command}`)
        return ok
      },
      removeRunContainers: async (runId: string) => void events.push(`remove ${runId}`),
    }
    const provider = createDockerSandboxProvider({
      runId: 'run-1',
      workspacePath: '/tmp/adamant/run-1',
      installCommand: 'npm ci',
      testCommand: 'npm test',
      sandbox,
    })

    await provider.runValidation({ attemptNumber: 1, candidateHash: 'a' })
    await provider.runValidation({ attemptNumber: 2, candidateHash: 'b' })
    await provider.dispose()

    assert.deepEqual(events, [
      'remove run-1',
      'run npm ci',
      'run npm test',
      'run npm ci',
      'run npm test',
      'remove run-1',
    ])
  })

  it('reports how long the install and the tests took together', async () => {
    const { provider: sandbox } = provider([
      { ...ok, durationMs: 40_000 },
      { ...ok, durationMs: 15_000 },
    ])

    const outcome = await sandbox.runValidation({ attemptNumber: 1, candidateHash: 'hash' })

    assert.equal(outcome.durationMs, 55_000)
  })

  it('reports the install time alone when the install fails', async () => {
    const { provider: sandbox } = provider([
      { ...ok, success: false, exitCode: 1, durationMs: 7_000 },
    ])

    const outcome = await sandbox.runValidation({ attemptNumber: 1, candidateHash: 'hash' })

    assert.equal(outcome.durationMs, 7_000)
  })

  it('mounts the repository cache into the install container only', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'adamant-cache-test-'))
    const dir = path.join(root, 'repo-1')
    try {
      const { seen, provider: sandbox } = provider([ok, ok], { cacheDir: dir })

      await sandbox.runValidation({ attemptNumber: 1, candidateHash: 'hash' })

      assert.equal(seen[0]?.cacheDir, dir)
      assert.equal(seen[0]?.env?.npm_config_cache, '/adamant-cache/npm')
      assert.equal(seen[0]?.env?.PIP_CACHE_DIR, '/adamant-cache/pip')
      assert.equal(seen[1]?.cacheDir, undefined, 'the test container gets no cache')
      assert.equal(seen[1]?.env, undefined)
      assert.ok((await fs.stat(dir)).isDirectory(), 'created before the first install')
      assert.ok((await fs.stat(path.join(dir, '.last-used'))).isFile(), 'stamped for eviction')
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it('tells pip not to cache when the repository has no cache directory', async () => {
    const { seen, provider: sandbox } = provider([ok, ok])

    await sandbox.runValidation({ attemptNumber: 1, candidateHash: 'hash' })

    assert.deepEqual(seen[0]?.env, { PIP_NO_CACHE_DIR: '1' })
    assert.equal(seen[0]?.cacheDir, undefined)
  })

  it('passes workdir option through to docker sandbox run calls', async () => {
    const { seen, provider: sandbox } = provider([ok, ok], { workdir: 'packages/backend' })

    await sandbox.runValidation({ attemptNumber: 1, candidateHash: 'hash' })

    assert.equal(seen[0]?.workdir, 'packages/backend')
    assert.equal(seen[1]?.workdir, 'packages/backend')
  })
})

describe('sandbox image warm-up', () => {
  const quiet = { log: () => {}, error: () => {} }

  it('pulls the configured image and says so', async () => {
    const pulled: string[] = []
    const docker = {
      pullImage: async (image: string) => {
        pulled.push(image)
        return true
      },
    }

    assert.equal(await warmSandboxImage('ghcr.io/acme/ci:1', docker, quiet), true)
    assert.deepEqual(pulled, ['ghcr.io/acme/ci:1'])
  })

  it('reports a pull that failed instead of throwing at boot', async () => {
    const errors: string[] = []
    const docker = { pullImage: async () => false }

    const warmed = await warmSandboxImage('node:22-bookworm-slim', docker, {
      log: () => {},
      error: (message: string) => void errors.push(message),
    })

    assert.equal(warmed, false)
    assert.match(errors[0] ?? '', /could not pull node:22-bookworm-slim/)
  })
})

describe('sandbox focused tests', () => {
  async function checkout(testScript: string) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'adamant-focus-test-'))
    await fs.writeFile(
      path.join(dir, 'package.json'),
      JSON.stringify({ scripts: { test: testScript } }),
    )
    await fs.mkdir(path.join(dir, 'src'))
    await fs.writeFile(path.join(dir, 'src', 'sum.test.ts'), '')
    return dir
  }
  const focus = ['src/sum.test.ts > sum > adds two numbers']
  const focused = "npm test -- 'src/sum.test.ts' -t 'adds two numbers'"

  it('runs the failing tests first and the whole suite only once they pass', async () => {
    const dir = await checkout('vitest run')
    try {
      const { seen, sandbox } = fakeDocker([ok, ok, { ...ok, durationMs: 5 }])
      const provider = createDockerSandboxProvider({
        runId: 'run-1',
        workspacePath: dir,
        installCommand: 'npm ci',
        testCommand: 'npm test',
        sandbox,
      })

      const outcome = await provider.runValidation({ attemptNumber: 2, candidateHash: 'b', focus })

      assert.equal(seen.length, 2, 'the focused tests and the suite share one container')
      assert.equal(seen[0]?.command, 'npm ci')
      assert.match(seen[1]?.command ?? '', /adds two numbers/)
      assert.match(seen[1]?.command ?? '', /npm test/)
      assert.equal(seen[1]?.network, 'none')
      assert.equal(outcome.verdict, 'pass')
      assert.deepEqual(outcome.commands, ['npm ci', 'npm test'], 'the suite is what was verified')
      assert.equal(outcome.durationMs, 20, 'install plus the one checks container')
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('stops at the failing tests while they still fail', async () => {
    const dir = await checkout('vitest run')
    try {
      const { seen, sandbox } = fakeDocker([
        ok,
        { ...ok, success: false, exitCode: 1, stdout: 'FAIL adds two numbers: expected 4' },
      ])
      const provider = createDockerSandboxProvider({
        runId: 'run-1',
        workspacePath: dir,
        installCommand: 'npm ci',
        testCommand: 'npm test',
        sandbox,
      })

      const outcome = await provider.runValidation({ attemptNumber: 2, candidateHash: 'b', focus })

      assert.equal(seen[0]?.command, 'npm ci')
      assert.match(seen[1]?.command ?? '', /adds two numbers/)
      assert.equal(
        seen.length,
        2,
        'the suite is in the same container and stops when the focus fails',
      )
      assert.equal(outcome.verdict, 'fail')
      assert.deepEqual(outcome.commands, ['npm ci', focused], 'says which run failed')
      assert.match(outcome.output, /expected 4/)
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('runs the whole suite as before when the runner is unknown or nothing is focused', async () => {
    const dir = await checkout('./scripts/test.sh')
    try {
      const { seen, sandbox } = fakeDocker([ok, ok, ok, ok])
      const provider = createDockerSandboxProvider({
        runId: 'run-1',
        workspacePath: dir,
        installCommand: 'npm ci',
        testCommand: 'npm test',
        sandbox,
      })

      await provider.runValidation({ attemptNumber: 2, candidateHash: 'b', focus })
      await provider.runValidation({ attemptNumber: 3, candidateHash: 'c' })

      // The fake install leaves nothing behind, so the second candidate installs again.
      assert.deepEqual(
        seen.map((call) => call.command),
        ['npm ci', 'npm test', 'npm ci', 'npm test'],
      )
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })
})

describe('sandbox cache eviction', () => {
  it('removes caches no install has touched within the age and keeps the rest', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'adamant-evict-test-'))
    try {
      const day = 24 * 60 * 60_000
      const now = Date.now()
      for (const [name, age] of [
        ['idle', 20 * day],
        ['fresh', 1 * day],
      ] as const) {
        await fs.mkdir(path.join(root, name))
        const marker = path.join(root, name, '.last-used')
        await fs.writeFile(marker, '')
        await fs.utimes(marker, (now - age) / 1000, (now - age) / 1000)
      }
      await fs.mkdir(path.join(root, 'unstamped'))
      await fs.writeFile(path.join(root, 'a-file'), '')

      const removed = await evictStaleCaches(root, 14 * day, now)

      assert.deepEqual(removed, ['idle'])
      assert.deepEqual((await fs.readdir(root)).sort(), ['a-file', 'fresh', 'unstamped'])
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it('is a no-op for a cache root that does not exist yet', async () => {
    assert.deepEqual(await evictStaleCaches(path.join(os.tmpdir(), 'adamant-missing-cache'), 1), [])
  })
})

describe('sandbox install reuse across candidates', () => {
  async function workspace() {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'adamant-sandbox-test-'))
    await fs.writeFile(path.join(dir, 'package.json'), '{"name":"eval"}')
    await fs.writeFile(path.join(dir, 'package-lock.json'), '{"lockfileVersion":3}')
    return dir
  }

  /** An install that leaves node_modules in the workspace, as `npm ci` does. */
  function installingDocker(dir: string, installResult: SandboxResult = ok) {
    const commands: string[] = []
    const sandbox = {
      run: async (options: SandboxExecutionOptions) => {
        commands.push(options.command)
        if (options.command === 'npm ci' && installResult.success) {
          await fs.mkdir(path.join(dir, 'node_modules'), { recursive: true })
        }
        return options.command === 'npm ci' ? installResult : ok
      },
    }
    return { commands, sandbox }
  }

  function sandboxFor(dir: string, docker: ReturnType<typeof installingDocker>) {
    return createDockerSandboxProvider({
      runId: 'run-1',
      workspacePath: dir,
      installCommand: 'npm ci',
      testCommand: 'npm test',
      sandbox: docker.sandbox,
    })
  }

  it('skips the install for a candidate that left every manifest alone', async () => {
    const dir = await workspace()
    try {
      const docker = installingDocker(dir)
      const sandbox = sandboxFor(dir, docker)

      await sandbox.runValidation({ attemptNumber: 1, candidateHash: 'a' })
      const second = await sandbox.runValidation({ attemptNumber: 2, candidateHash: 'b' })

      assert.deepEqual(docker.commands, ['npm ci', 'npm test', 'npm test'])
      assert.equal(second.verdict, 'pass')
      assert.deepEqual(second.commands, ['npm ci', 'npm test'], 'what was verified is unchanged')
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('reinstalls when a candidate changes a lockfile', async () => {
    const dir = await workspace()
    try {
      const docker = installingDocker(dir)
      const sandbox = sandboxFor(dir, docker)

      await sandbox.runValidation({ attemptNumber: 1, candidateHash: 'a' })
      await fs.writeFile(path.join(dir, 'package-lock.json'), '{"lockfileVersion":3,"x":1}')
      await sandbox.runValidation({ attemptNumber: 2, candidateHash: 'b' })

      assert.deepEqual(docker.commands, ['npm ci', 'npm test', 'npm ci', 'npm test'])
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('reinstalls when the reset between candidates removed what install wrote', async () => {
    const dir = await workspace()
    try {
      const docker = installingDocker(dir)
      const sandbox = sandboxFor(dir, docker)

      await sandbox.runValidation({ attemptNumber: 1, candidateHash: 'a' })
      await fs.rm(path.join(dir, 'node_modules'), { recursive: true })
      await sandbox.runValidation({ attemptNumber: 2, candidateHash: 'b' })

      assert.deepEqual(docker.commands, ['npm ci', 'npm test', 'npm ci', 'npm test'])
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('never reuses an install that failed', async () => {
    const dir = await workspace()
    try {
      const docker = installingDocker(dir, { ...ok, success: false, exitCode: 1 })
      const sandbox = sandboxFor(dir, docker)

      const first = await sandbox.runValidation({ attemptNumber: 1, candidateHash: 'a' })
      await sandbox.runValidation({ attemptNumber: 2, candidateHash: 'b' })

      assert.equal(first.verdict, 'fail')
      assert.deepEqual(docker.commands, ['npm ci', 'npm ci'])
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })
})

describe('an install that fails on the unchanged code', () => {
  const denied: SandboxResult = {
    ...ok,
    success: false,
    exitCode: 1,
    stdout: '',
    stderr: "Error: [Errno 13] Permission denied: '/workspace/.adamant-venv'",
  }
  const attempt = { attemptNumber: 1, candidateHash: 'hash' }
  const checking = (results: readonly SandboxResult[], checks: Partial<FailedChecks> = {}) => {
    const { seen, sandbox } = fakeDocker(results)
    return {
      seen,
      provider: createDockerSandboxProvider({
        runId: 'run-1',
        workspacePath: '/tmp/adamant/run-1',
        installCommand: 'npm ci',
        testCommand: 'npm test',
        sandbox,
        failedChecks: async () => ({ ...NO_FAILED_CHECKS, ...checks }),
      }),
    }
  }

  it('is not held against the candidates checked after it', async () => {
    const { provider: sandbox } = checking([denied])
    await sandbox.prepare?.()

    const quick = await sandbox.quickCheck?.({ candidateHash: 'hash' })
    const full = await sandbox.runValidation(attempt)

    for (const outcome of [quick, full]) {
      assert.equal(outcome?.verdict, 'error')
      assert.equal(outcome?.baseInstallFailed, true)
      assert.match(outcome?.output ?? '', /Errno 13/)
    }
  })

  it('stays the candidate’s failure when nothing was installed before the candidate', async () => {
    const { provider: sandbox } = checking([denied])

    const outcome = await sandbox.runValidation(attempt)

    assert.equal(outcome.verdict, 'fail')
    assert.equal(outcome.baseInstallFailed, undefined)
  })

  it('stays the candidate’s failure when the install is what CI failed on', async () => {
    const { provider: sandbox } = checking([denied], { installFailed: true })
    await sandbox.prepare?.()

    const outcome = await sandbox.runValidation(attempt)

    assert.equal(outcome.verdict, 'fail')
    assert.equal(outcome.baseInstallFailed, undefined)
  })

  it('is the candidate’s failure once the unchanged code has installed', async () => {
    const { provider: sandbox } = checking([ok, denied])
    await sandbox.prepare?.()

    const outcome = await sandbox.runValidation(attempt)

    assert.equal(outcome.verdict, 'fail')
    assert.equal(outcome.baseInstallFailed, undefined)
  })

  it('stops being the verdict once an install goes through', async () => {
    const { provider: sandbox } = checking([denied, ok, ok])
    await sandbox.prepare?.()

    const outcome = await sandbox.runValidation(attempt)

    assert.equal(outcome.verdict, 'pass')
  })
})

describe('the repository cache marker', () => {
  it('is written, and never through a link the install left in its place', async (t) => {
    if (process.platform === 'win32') return t.skip('needs POSIX links')
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'adamant-marker-test-'))
    try {
      const cacheDir = path.join(root, 'cache')
      const { provider: sandbox } = provider([ok, ok], { cacheDir })
      await sandbox.runValidation({ attemptNumber: 1, candidateHash: 'a' })
      assert.match(await fs.readFile(path.join(cacheDir, '.last-used'), 'utf8'), /^\d{4}-/)

      // The cache is mounted writable into the install container, which can do this.
      const target = path.join(root, 'not-the-cache')
      await fs.writeFile(target, 'untouched')
      await fs.rm(path.join(cacheDir, '.last-used'))
      await fs.symlink(target, path.join(cacheDir, '.last-used'))

      const outcome = await sandbox.runValidation({ attemptNumber: 2, candidateHash: 'b' })

      assert.equal(outcome.verdict, 'pass')
      assert.equal(await fs.readFile(target, 'utf8'), 'untouched')
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })
})

describe('sandbox checks inside a repair', () => {
  async function checkout(testScript: string) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'adamant-check-test-'))
    await fs.writeFile(
      path.join(dir, 'package.json'),
      JSON.stringify({ scripts: { test: testScript } }),
    )
    await fs.mkdir(path.join(dir, 'src'))
    await fs.writeFile(path.join(dir, 'src', 'sum.test.ts'), '')
    return dir
  }
  const focus = ['src/sum.test.ts > sum > adds two numbers']
  const focused = "npm test -- 'src/sum.test.ts' -t 'adds two numbers'"

  /** An install that leaves node_modules behind, as a real one does, so it can be reused. */
  function installingDocker(dir: string, release?: Promise<void>) {
    const seen: string[] = []
    const sandbox = {
      run: async (options: SandboxExecutionOptions) => {
        seen.push(options.command)
        if (options.command === 'npm ci') {
          await release
          await fs.mkdir(path.join(dir, 'node_modules'), { recursive: true })
        }
        return ok
      },
    }
    return { seen, sandbox }
  }

  it('installs once early, checks only the failing tests, and lets validation reuse the install', async () => {
    const dir = await checkout('vitest run')
    try {
      const { seen, sandbox } = installingDocker(dir)
      const provider = createDockerSandboxProvider({
        runId: 'run-1',
        workspacePath: dir,
        installCommand: 'npm ci',
        testCommand: 'npm test',
        sandbox,
      })
      await provider.prepare?.()
      const check = await provider.check?.(focus)
      assert.equal(check?.verdict, 'pass')
      assert.deepEqual(check?.commands, ['npm ci', focused])
      const outcome = await provider.runValidation({ attemptNumber: 1, candidateHash: 'a', focus })
      assert.equal(outcome.verdict, 'pass')
      assert.deepEqual(outcome.commands, ['npm ci', 'npm test'])
      assert.deepEqual(seen.slice(0, 2), ['npm ci', focused])
      assert.match(seen[2] ?? '', /adds two numbers/)
      assert.match(seen[2] ?? '', /\(npm test\)/)
      assert.equal(seen.length, 3)
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('never runs a second install over one already in progress', async () => {
    const dir = await checkout('vitest run')
    try {
      let release = () => {}
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      const { seen, sandbox } = installingDocker(dir, gate)
      const provider = createDockerSandboxProvider({
        runId: 'run-1',
        workspacePath: dir,
        installCommand: 'npm ci',
        testCommand: 'npm test',
        sandbox,
      })
      const prepared = provider.prepare?.()
      const validated = provider.runValidation({ attemptNumber: 1, candidateHash: 'a' })
      release()
      await prepared
      await validated
      assert.deepEqual(seen, ['npm ci', 'npm test'])
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('runs full suite exactly once on a first-try pass', async () => {
    const dir = await checkout('vitest run')
    try {
      const { seen, sandbox } = installingDocker(dir)
      const provider = createDockerSandboxProvider({
        runId: 'run-1',
        workspacePath: dir,
        installCommand: 'npm ci',
        testCommand: 'npm test',
        sandbox,
      })

      // 1. Agent repairs and calls quickCheck (try_patch)
      const quick = await provider.quickCheck?.({ candidateHash: 'cand-1', focus })
      assert.equal(quick?.verdict, 'pass')
      // quickCheck ran install and focused command, NOT full suite 'npm test'
      assert.deepEqual(quick?.commands, ['npm ci', focused])
      assert.equal(seen.filter((c) => c === 'npm test').length, 0)

      // 2. Outer sandboxNode validates candidate for publication gate
      const finalResult = await provider.runValidation({
        attemptNumber: 1,
        candidateHash: 'cand-1',
        focus,
      })
      assert.equal(finalResult.verdict, 'pass')

      // The suite runs once, inside the validation container, and it is the command recorded as verified.
      const validation = seen.at(-1) ?? ''
      assert.equal((validation.match(/\(npm test\)/g) ?? []).length, 1)
      assert.equal(seen.filter((cmd) => cmd === focused).length, 1)
      assert.deepEqual(finalResult.commands, ['npm ci', 'npm test'])
      assert.equal(seen.length, 3)
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('runs failed CI step commands during fast check when no tests named', async () => {
    const dir = await checkout('npm test')
    try {
      const lint: FailedCommand = {
        script: 'npm run lint',
        command: "bash -e -c 'npm run lint'",
        workdir: 'web',
      }
      const { seen, sandbox } = installingDocker(dir)
      const provider = createDockerSandboxProvider({
        runId: 'run-1',
        workspacePath: dir,
        installCommand: 'npm ci',
        testCommand: 'npm test',
        sandbox,
        failedChecks: async () => ({ ...NO_FAILED_CHECKS, commands: [lint] }),
      })

      // When focus is empty (e.g. lint failure)
      const check = await provider.check?.([])
      assert.equal(check?.verdict, 'pass')
      assert.deepEqual(check?.commands, ['npm ci', 'npm run lint'])
      // Check executed install and the failed check command, but not the test command
      assert.deepEqual(seen, ['npm ci', "bash -e -c 'npm run lint'"])
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('has no check to offer for an unknown runner, and installs nothing for it', async () => {
    const dir = await checkout('make test')
    try {
      const { seen, sandbox } = installingDocker(dir)
      const provider = createDockerSandboxProvider({
        runId: 'run-1',
        workspacePath: dir,
        installCommand: 'npm ci',
        testCommand: 'npm test',
        sandbox,
      })
      assert.equal(await provider.check?.(focus), null)
      assert.deepEqual(seen, [])
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  const testStep: FailedCommand = {
    script: 'npm test',
    command: "bash -e -c 'npm test'",
    workdir: '.',
  }

  function reproducer(dir: string, failedChecks: () => Promise<FailedChecks>, failing?: string) {
    const seen: string[] = []
    const sandbox = {
      run: async (options: SandboxExecutionOptions) => {
        seen.push(options.command)
        if (options.command === 'npm ci') {
          await fs.mkdir(path.join(dir, 'node_modules'), { recursive: true })
        }
        return options.command === failing
          ? { ...ok, success: false, exitCode: 1, stdout: 'AssertionError: expected 3' }
          : ok
      },
    }
    const provider = createDockerSandboxProvider({
      runId: 'run-1',
      workspacePath: dir,
      installCommand: 'npm ci',
      testCommand: 'npm test',
      sandbox,
      failedChecks,
    })
    return { seen, provider }
  }

  it('reproduces a failure from the focused tests alone, without the full suite', async () => {
    const dir = await checkout('vitest run')
    try {
      const { seen, provider } = reproducer(
        dir,
        async () => ({ ...NO_FAILED_CHECKS, commands: [testStep] }),
        focused,
      )
      const result = await provider.reproduce?.(focus)
      assert.equal(result?.verdict, 'fail')
      assert.deepEqual(seen, ['npm ci', focused])
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('runs the failed test step whole before calling a focused pass "not reproduced"', async () => {
    const dir = await checkout('vitest run')
    try {
      const { seen, provider } = reproducer(
        dir,
        async () => ({ ...NO_FAILED_CHECKS, commands: [testStep] }),
        'npm test',
      )
      const result = await provider.reproduce?.(focus)
      assert.equal(result?.verdict, 'fail', 'a test that fails only in the suite still reproduces')
      assert.deepEqual(seen, ['npm ci', focused, 'npm test'])
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('passes only once every failed step has passed as CI ran it', async () => {
    const dir = await checkout('vitest run')
    try {
      const { seen, provider } = reproducer(dir, async () => ({
        ...NO_FAILED_CHECKS,
        commands: [testStep],
      }))
      const result = await provider.reproduce?.(focus)
      assert.equal(result?.verdict, 'pass')
      assert.deepEqual(result?.commands, ['npm ci', focused, 'npm test'])
      assert.deepEqual(seen, ['npm ci', focused, 'npm test'])
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('is inconclusive when a focused pass is all it has', async () => {
    const dir = await checkout('vitest run')
    try {
      const { seen, provider } = reproducer(dir, async () => NO_FAILED_CHECKS)
      assert.equal(await provider.reproduce?.(focus), null)
      assert.deepEqual(seen, ['npm ci', focused])
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('is inconclusive when a failed step cannot be re-run, and runs nothing', async () => {
    const dir = await checkout('vitest run')
    try {
      const { seen, provider } = reproducer(dir, async () => ({
        ...NO_FAILED_CHECKS,
        commands: [testStep],
        blocked: ['Deploy uses secrets'],
      }))
      assert.equal(await provider.reproduce?.(focus), null)
      assert.deepEqual(seen, [])
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('reports an install failure on clean code as an error, not a reproduction', async () => {
    const dir = await checkout('vitest run')
    try {
      const { provider } = reproducer(
        dir,
        async () => ({ ...NO_FAILED_CHECKS, commands: [testStep] }),
        'npm ci',
      )
      const result = await provider.reproduce?.(focus)
      assert.equal(result?.verdict, 'error')
      assert.equal(result?.baseInstallFailed, true)
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('falls back to the full validation when a trial has nothing quick to run', async () => {
    const dir = await checkout('npm test')
    try {
      const { seen, provider } = reproducer(dir, async () => ({
        ...NO_FAILED_CHECKS,
        commands: [testStep],
      }))
      const quick = await provider.quickCheck?.({ candidateHash: 'cand-1' })
      assert.equal(quick?.verdict, 'pass')
      assert.deepEqual(seen, ['npm ci', 'npm test'], 'an install alone is never a pass')
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('returns null from reproduce when no focused command and no failed checks exist', async () => {
    const dir = await checkout('make test')
    try {
      const { seen, sandbox } = installingDocker(dir)
      const provider = createDockerSandboxProvider({
        runId: 'run-1',
        workspacePath: dir,
        installCommand: 'npm ci',
        testCommand: 'npm test',
        sandbox,
      })
      assert.equal(await provider.reproduce?.([]), null)
      assert.deepEqual(seen, [])
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })
})
