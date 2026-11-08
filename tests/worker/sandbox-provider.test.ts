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
    assert.deepEqual(
      seen.map((call) => [call.command, call.network, call.workdir]),
      [
        ['npm ci', 'registry-only', undefined],
        [lint.command, 'none', 'web'],
        ['npm test', 'none', undefined],
      ],
    )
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

    assert.equal(seen.length, 3)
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

describe('sandbox provider reproducing a failure', () => {
  const lint: FailedCommand = {
    script: 'npm run lint',
    command: "bash -e -c 'npm run lint'",
    workdir: 'web',
  }
  const red: SandboxResult = { ...ok, success: false, exitCode: 1, stdout: 'red' }
  const setup = (results: readonly SandboxResult[], checks: Partial<FailedChecks> = {}) => {
    const { seen, sandbox } = fakeDocker(results)
    return {
      seen,
      sandbox: createDockerSandboxProvider({
        runId: 'run-1',
        workspacePath: '/tmp/adamant/run-1',
        installCommand: 'npm ci',
        testCommand: 'npm test',
        sandbox,
        failedChecks: async () => ({ ...NO_FAILED_CHECKS, ...checks }),
      }),
    }
  }

  it('has reproduced it when a failed step fails, without running the tests', async () => {
    const { seen, sandbox } = setup([ok, red, ok], { commands: [lint] })

    const result = await sandbox.reproduce({})

    assert.equal(result.status, 'reproduced')
    assert.deepEqual(result.commands, ['npm ci', 'npm run lint'])
    assert.equal(result.durationMs, 20)
    assert.deepEqual(
      seen.map((call) => [call.command, call.network, call.workdir]),
      [
        ['npm ci', 'registry-only', undefined],
        [lint.command, 'none', 'web'],
      ],
    )
  })

  it('lets the unpatched install run its scripts, and a candidate’s never', async () => {
    const reproducing = setup([ok, red], { commands: [lint] })
    await reproducing.sandbox.reproduce({})
    assert.equal(reproducing.seen[0]?.env?.npm_config_ignore_scripts, undefined)

    const candidate = setup([ok, ok])
    await candidate.sandbox.runValidation({ attemptNumber: 1, candidateHash: 'a' })
    assert.equal(candidate.seen[0]?.env?.npm_config_ignore_scripts, 'true')
    assert.equal(candidate.seen[0]?.env?.YARN_ENABLE_SCRIPTS, 'false')
  })

  it('uses the candidate install command only for a candidate', async () => {
    const { seen, sandbox: fake } = fakeDocker([ok, red, ok, ok])
    const dir = '/tmp/adamant/run-1'
    const sandbox = createDockerSandboxProvider({
      runId: 'run-1',
      workspacePath: dir,
      installCommand: 'yarn install',
      candidateInstallCommand: 'yarn install --ignore-scripts',
      testCommand: 'npm test',
      sandbox: fake,
    })

    await sandbox.reproduce({})
    await sandbox.runValidation({ attemptNumber: 1, candidateHash: 'a' })

    assert.deepEqual(
      seen.map((call) => call.command),
      ['yarn install', 'npm test', 'yarn install --ignore-scripts', 'npm test'],
    )
  })

  it('runs a step that is the test command too', async () => {
    const same = { script: 'npm test', command: "bash -e -c 'npm test'", workdir: '.' }
    const { seen, sandbox } = setup([ok, red], { commands: [same] })

    assert.equal((await sandbox.reproduce({})).status, 'reproduced')
    assert.equal(seen[1]?.command, same.command)
  })

  it('reports passed when every failed step passes', async () => {
    const { sandbox } = setup([ok, ok], { commands: [lint] })
    assert.equal((await sandbox.reproduce({})).status, 'passed')
  })

  it('falls back on the tests when no failed step is known', async () => {
    const { seen, sandbox } = setup([ok, red])

    assert.equal((await sandbox.reproduce({})).status, 'reproduced')
    assert.deepEqual(
      seen.map((call) => [call.command, call.workdir]),
      [
        ['npm ci', undefined],
        ['npm test', undefined],
      ],
    )
  })

  it('stops at once, with no container, when a step cannot be run', async () => {
    const { seen, sandbox } = setup([ok], { blocked: ['needs CI secrets'] })

    const result = await sandbox.reproduce({})

    assert.equal(result.status, 'blocked')
    assert.match(result.output, /needs CI secrets/)
    assert.equal(seen.length, 0)
  })

  it('counts a failed install only when an install step is what failed in CI', async () => {
    const expected = setup([red], { installFailed: true })
    assert.equal((await expected.sandbox.reproduce({})).status, 'reproduced')

    const unrelated = setup([red], { commands: [lint] })
    assert.equal((await unrelated.sandbox.reproduce({})).status, 'install_failed')
    assert.equal(unrelated.seen.length, 1, 'nothing runs without dependencies')
  })

  it('does not call an install that now works a reproduction', async () => {
    const { sandbox } = setup([ok, ok], { installFailed: true })
    assert.equal((await sandbox.reproduce({})).status, 'passed')
  })

  for (const exitCode of [126, 127]) {
    it(`treats exit ${exitCode} as a command the sandbox lacks, not the failure`, async () => {
      const { sandbox } = setup([ok, { ...red, exitCode }], { commands: [lint] })
      assert.equal((await sandbox.reproduce({})).status, 'missing_command')
    })
  }

  it('reports a timeout and an infrastructure problem as neither pass nor failure', async () => {
    const timedOut = setup([ok, { ...red, reason: 'TIMEOUT', exitCode: null }], {
      commands: [lint],
    })
    assert.equal((await timedOut.sandbox.reproduce({})).status, 'timeout')

    const broken = setup([{ ...red, reason: 'INFRA_FAILURE', exitCode: null }], {
      installFailed: true,
    })
    assert.equal((await broken.sandbox.reproduce({})).status, 'error')
  })

  it('leaves the install for the first candidate when nothing changed it', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'adamant-reproduce-'))
    try {
      await fs.writeFile(path.join(dir, 'package.json'), '{}')
      const run = async (options: SandboxExecutionOptions) => {
        calls.push(options.command)
        if (options.command === 'npm ci') await fs.mkdir(path.join(dir, 'node_modules'))
        return options.command === lint.command && calls.length === 2 ? red : ok
      }
      const calls: string[] = []
      const sandbox = createDockerSandboxProvider({
        runId: 'run-1',
        workspacePath: dir,
        installCommand: 'npm ci',
        testCommand: 'npm test',
        sandbox: { run },
        failedChecks: async () => ({ ...NO_FAILED_CHECKS, commands: [lint] }),
      })

      await sandbox.reproduce({})
      await sandbox.runValidation({ attemptNumber: 1, candidateHash: 'a' })

      assert.deepEqual(calls, ['npm ci', lint.command, lint.command, 'npm test'])
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })
})

describe('sandbox provider', () => {
  it('installs through the registry network and runs the tests with none', async () => {
    const { seen, provider: sandbox } = provider([ok, ok])

    const outcome = await sandbox.runValidation({ attemptNumber: 1, candidateHash: 'hash' })

    assert.equal(outcome.verdict, 'pass')
    assert.deepEqual(
      seen.map((call) => [call.command, call.network]),
      [
        ['npm ci', 'registry-only'],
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

    assert.equal(seen[0]?.env?.PIP_NO_CACHE_DIR, '1')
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

      assert.deepEqual(
        seen.map((call) => [call.command, call.network]),
        [
          ['npm ci', 'registry-only'],
          [focused, 'none'],
          ['npm test', 'none'],
        ],
      )
      assert.equal(outcome.verdict, 'pass')
      assert.deepEqual(outcome.commands, ['npm ci', 'npm test'], 'the suite is what was verified')
      assert.equal(outcome.durationMs, 25, 'install, focused and full runs together')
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

      assert.deepEqual(
        seen.map((call) => call.command),
        ['npm ci', focused],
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
