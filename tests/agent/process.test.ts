import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { runCli } from '../../server/agent/providers/cli.ts'
import { defaultMaxAgents } from '../../server/orchestrator/settings.ts'
import { launchPlan, shimTarget } from '../../server/shared/process.ts'

// The shim npm's cmd-shim writes for a global install, as on a Windows machine.
const NPM_SHIM = `@ECHO off\r
GOTO start\r
:find_dp0\r
SET dp0=%~dp0\r
EXIT /b\r
:start\r
SETLOCAL\r
CALL :find_dp0\r
\r
IF EXIST "%dp0%\\node.exe" (\r
  SET "_prog=%dp0%\\node.exe"\r
) ELSE (\r
  SET "_prog=node"\r
  SET PATHEXT=%PATHEXT:;.JS;=;%\r
)\r
\r
endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r
`

// pnpm's shim names its runtime inline instead.
const PNPM_SHIM = `@SETLOCAL
@IF EXIST "%~dp0\\node.exe" (
  "%~dp0\\node.exe"  "%~dp0\\..\\global\\5\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*
) ELSE (
  @SET PATHEXT=%PATHEXT:;.JS;=;%
  node  "%~dp0\\..\\global\\5\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*
)`

// npm cmd-shim 9 (current `npm install -g`): PATHEXT is set on the launch line, target still %dp0%.
const NPM_SHIM_V9 = `@ECHO off\r
GOTO start\r
:find_dp0\r
SET dp0=%~dp0\r
EXIT /b\r
:start\r
SETLOCAL\r
CALL :find_dp0\r
\r
IF EXIST "%dp0%\\node.exe" (\r
  SET "_prog=%dp0%\\node.exe"\r
) ELSE (\r
  SET "_prog=node"\r
)\r
\r
endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & set PATHEXT=%PATHEXT:;.JS;=;% & "%_prog%" "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r
`

// pnpm cmd-shim when the store is on another drive: the script is quoted absolute, not %~dp0-relative.
const PNPM_ABSOLUTE_SHIM = `@SETLOCAL\r
@IF EXIST "%~dp0\\node.exe" (\r
  "%~dp0\\node.exe"  "D:\\pnpm-store\\codex\\bin\\codex.js" %*\r
) ELSE (\r
  @SET PATHEXT=%PATHEXT:;.JS;=;%\r
  node  "D:\\pnpm-store\\codex\\bin\\codex.js" %*\r
)\r
`

const PNPM_PINNED_ABSOLUTE_SHIM = `@SETLOCAL\r
@"C:\\Program Files\\nodejs\\node.exe" "D:/pnpm-store/claude/cli.js" %*\r
`

const NPM_DIR = 'C:\\Users\\dev\\AppData\\Roaming\\npm'

describe('starting CLIs on every platform', () => {
  it('resolves the current npm cmd-shim script', () => {
    assert.equal(
      shimTarget(`${NPM_DIR}\\codex.cmd`, NPM_SHIM_V9),
      `${NPM_DIR}\\node_modules\\@openai\\codex\\bin\\codex.js`,
    )
  })

  it('resolves a pnpm shim whose script path is absolute', () => {
    assert.equal(
      shimTarget(`${NPM_DIR}\\codex.cmd`, PNPM_ABSOLUTE_SHIM),
      'D:\\pnpm-store\\codex\\bin\\codex.js',
    )
    assert.equal(
      shimTarget('C:\\pnpm\\claude.cmd', PNPM_PINNED_ABSOLUTE_SHIM),
      'D:\\pnpm-store\\claude\\cli.js',
    )
    const prompt = 'fix it & del /q *'
    const plan = launchPlan(
      `${NPM_DIR}\\codex.cmd`,
      ['exec', prompt],
      'win32',
      () => PNPM_ABSOLUTE_SHIM,
      () => false,
    )
    assert.notEqual(plan.command.toLowerCase(), 'cmd.exe')
    assert.deepEqual(plan.args, ['D:\\pnpm-store\\codex\\bin\\codex.js', 'exec', prompt])
  })

  it('finds the script behind an npm or pnpm shim', () => {
    assert.equal(
      shimTarget(`${NPM_DIR}\\codex.cmd`, NPM_SHIM),
      `${NPM_DIR}\\node_modules\\@openai\\codex\\bin\\codex.js`,
    )
    assert.equal(
      shimTarget('C:\\pnpm\\claude.cmd', PNPM_SHIM),
      'C:\\global\\5\\node_modules\\@anthropic-ai\\claude-code\\cli.js',
    )
    assert.equal(shimTarget('C:\\x\\run.cmd', '@echo hello'), null)
  })

  it('runs a shim’s script with Node and passes arguments untouched, never through cmd.exe', () => {
    const prompt = 'fix it & del /q * | echo "%PATH%"'
    const plan = launchPlan(
      `${NPM_DIR}\\codex.cmd`,
      ['exec', prompt],
      'win32',
      () => NPM_SHIM,
      () => false,
    )
    assert.notEqual(plan.command.toLowerCase(), 'cmd.exe')
    assert.deepEqual(plan.args, [
      `${NPM_DIR}\\node_modules\\@openai\\codex\\bin\\codex.js`,
      'exec',
      prompt,
    ])
    // A node.exe beside the shim is the one it would have used.
    const beside = launchPlan(
      `${NPM_DIR}\\codex.cmd`,
      [],
      'win32',
      () => NPM_SHIM,
      () => true,
    )
    assert.equal(beside.command, `${NPM_DIR}\\node.exe`)
  })

  it('starts a native binary behind a shim directly, and leaves other platforms alone', () => {
    const native = launchPlan(
      'C:\\tools\\cursor-agent.cmd',
      ['-p'],
      'win32',
      () => '"%~dp0\\bin\\cursor-agent.exe" %*',
      () => false,
    )
    assert.deepEqual([native.command, native.args], ['C:\\tools\\bin\\cursor-agent.exe', ['-p']])
    assert.deepEqual(launchPlan('/usr/local/bin/codex', ['exec'], 'darwin'), {
      command: '/usr/local/bin/codex',
      args: ['exec'],
      env: {},
    })
    assert.deepEqual(
      launchPlan('C:\\bin\\claude.exe', ['-p'], 'win32').command,
      'C:\\bin\\claude.exe',
    )
  })

  it(
    'launches Windows npm Codex commands without the console-opening wrapper',
    { skip: process.platform !== 'win32' || !['x64', 'arm64'].includes(process.arch) },
    async () => {
      const directory = await mkdtemp(join(tmpdir(), 'adamant codex npm-'))
      try {
        const shim = join(directory, 'codex.cmd')
        const root = join(directory, 'node_modules', '@openai', 'codex')
        const native = join(root, 'node_modules', '@openai', `codex-win32-${process.arch}`)
        const triple = process.arch === 'x64' ? 'x86_64-pc-windows-msvc' : 'aarch64-pc-windows-msvc'
        const binary = join(native, 'vendor', triple, 'bin', 'codex.exe')
        await mkdir(join(root, 'bin'), { recursive: true })
        await mkdir(dirname(binary), { recursive: true })
        await writeFile(shim, NPM_SHIM_V9)
        await writeFile(join(root, 'bin', 'codex.js'), '')
        await writeFile(join(native, 'package.json'), '{}')
        await writeFile(binary, '')
        const executable = await realpath(binary)
        for (const args of [
          ['app-server'],
          ['exec', '--json', ''],
          ['login', 'status'],
          ['--version'],
        ]) {
          const plan = launchPlan(shim, args)
          assert.equal(await realpath(plan.command), executable, args.join(' '))
          assert.deepEqual(plan.args, args)
        }
      } finally {
        await rm(directory, { recursive: true, force: true })
      }
    },
  )

  it('refuses a shim it cannot read as one, instead of guessing', () => {
    assert.throws(
      () =>
        launchPlan(
          'C:\\x\\odd.cmd',
          [],
          'win32',
          () => '@echo off',
          () => false,
        ),
      /reinstall the CLI/,
    )
  })

  it(
    'runs an agent CLI below normal priority',
    { skip: process.platform === 'win32' ? 'nice values are a POSIX reading' : false },
    async () => {
      const outcome = await runCli({
        binary: process.execPath,
        args: ['-e', "console.log(require('node:os').getPriority())"],
        cwd: tmpdir(),
        env: { PATH: process.env.PATH ?? '' },
        stdin: null,
        timeoutMs: 20_000,
      })
      assert.equal(outcome.code, 0)
      // Below normal is nice 10 on macOS and Linux; higher means lower priority.
      assert.ok(Number(outcome.stdout.trim()) >= 10, outcome.stdout)
    },
  )

  it(
    'runs an interactive turn at normal priority',
    { skip: process.platform === 'win32' ? 'nice values are a POSIX reading' : false },
    async () => {
      const outcome = await runCli({
        binary: process.execPath,
        args: ['-e', "console.log(require('node:os').getPriority())"],
        cwd: tmpdir(),
        env: { PATH: process.env.PATH ?? '' },
        stdin: null,
        timeoutMs: 20_000,
        foreground: true,
      })
      assert.equal(outcome.code, 0)
      assert.ok(Number(outcome.stdout.trim()) < 10, outcome.stdout)
    },
  )

  it(
    'ends a turn when the CLI exits even if a process it started keeps the output open',
    { skip: process.platform === 'win32' ? 'POSIX process groups' : false },
    async () => {
      const started = Date.now()
      const outcome = await runCli({
        binary: process.execPath,
        args: [
          '-e',
          "require('node:child_process').spawn(process.execPath,['-e','setTimeout(()=>{},60000)'],{stdio:'inherit'}).unref();console.log('done')",
        ],
        cwd: tmpdir(),
        env: { PATH: process.env.PATH ?? '' },
        stdin: null,
        timeoutMs: 60_000,
        idleTimeoutMs: 30_000,
      })
      assert.equal(outcome.code, 0)
      assert.equal(outcome.timedOut, false)
      assert.match(outcome.stdout, /done/)
      assert.ok(Date.now() - started < 10_000)
    },
  )
})

describe('agents at once', () => {
  const GB = 1024 ** 3
  it('fits the machine: fewer on a small laptop, never more than four', () => {
    assert.equal(defaultMaxAgents(4, 8 * GB), 1)
    assert.equal(defaultMaxAgents(8, 16 * GB), 2)
    assert.equal(defaultMaxAgents(12, 18 * GB), 2)
    assert.equal(defaultMaxAgents(16, 64 * GB), 4)
    assert.equal(defaultMaxAgents(64, 512 * GB), 4)
    assert.equal(defaultMaxAgents(2, 4 * GB), 1)
  })
})
