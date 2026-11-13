import assert from 'node:assert/strict'
import { isAbsolute } from 'node:path/posix'
import { describe, it } from 'node:test'
import {
  MAX_WRITE_LENGTH,
  matchAllowedCwd,
  reusedTerminalIdArgument,
  shellIdArgument,
  terminalArgsArgument,
  terminalCwdArgument,
  terminalEnvArgument,
  terminalEnvironment,
  terminalIdArgument,
  terminalSizeArgument,
  terminalTitleArgument,
  terminalWriteArgument,
} from '../../apps/desktop/src/main/terminal/rules.mts'

describe('where a terminal may start', () => {
  const allowed = ['/Users/a', '/Users/a/code/api', '/Users/a/.adamant/worktrees/api/fix']

  it('accepts null for the home folder and an absolute path for a folder', () => {
    assert.equal(terminalCwdArgument(null, isAbsolute), null)
    assert.equal(terminalCwdArgument(undefined, isAbsolute), null)
    assert.equal(terminalCwdArgument('/Users/a/code/api', isAbsolute), '/Users/a/code/api')
  })

  it('refuses a relative path, an empty one, a non-string and a path with a NUL', () => {
    for (const bad of ['code/api', './api', '', 42, {}, ['/Users/a'], '/Users/a\0/x']) {
      assert.throws(() => terminalCwdArgument(bad, isAbsolute), /absolute folder/)
    }
    assert.throws(() => terminalCwdArgument(`/${'a'.repeat(5000)}`, isAbsolute))
  })

  it('allows exactly the home folder, a saved folder or one of its worktrees', () => {
    for (const path of allowed) assert.equal(matchAllowedCwd(path, allowed), path)
  })

  it('refuses a folder inside an allowed one, a climb out of one, and a near miss', () => {
    assert.equal(matchAllowedCwd('/Users/a/code/api/src', allowed), null)
    assert.equal(matchAllowedCwd('/Users/a/code/api/../../.ssh', allowed), null)
    assert.equal(matchAllowedCwd('/Users/a/code/api/', allowed), null)
    assert.equal(matchAllowedCwd('/Users/a/code', allowed), null)
    assert.equal(matchAllowedCwd('/etc', allowed), null)
    assert.equal(matchAllowedCwd('/Users/a', []), null)
  })
})

describe('the environment a shell starts with', () => {
  const base = {
    PATH: '/usr/bin:/bin',
    HOME: '/Users/a',
    LANG: 'de_DE.UTF-8',
    ADAMANT_API_URL: 'http://localhost:8787',
    ADAMANT_SESSION: 'secret',
    VITE_DEV_SERVER_URL: 'http://localhost:5273',
    ELECTRON_RUN_AS_NODE: '1',
    UNSET: undefined,
  }
  const input = { base, extra: {}, platform: 'darwin', locale: 'en-US', appVersion: '0.1.0' }

  it('keeps the user’s variables and drops everything of the app’s own', () => {
    const env = terminalEnvironment(input)
    assert.equal(env.PATH, '/usr/bin:/bin')
    assert.equal(env.HOME, '/Users/a')
    assert.equal(env.LANG, 'de_DE.UTF-8')
    for (const name of Object.keys(env)) assert.ok(!name.startsWith('ADAMANT_'), name)
    assert.ok(!('VITE_DEV_SERVER_URL' in env))
    assert.ok(!('ELECTRON_RUN_AS_NODE' in env))
    assert.ok(!('UNSET' in env))
  })

  it('adds what Settings asks for, over the inherited value', () => {
    const env = terminalEnvironment({ ...input, extra: { PATH: '/opt/bin', EDITOR: 'vim' } })
    assert.equal(env.PATH, '/opt/bin')
    assert.equal(env.EDITOR, 'vim')
  })

  it('lets Settings set a variable on purpose even when it is named like the app’s', () => {
    const env = terminalEnvironment({ ...input, extra: { ADAMANT_API_URL: 'https://api.test' } })
    assert.equal(env.ADAMANT_API_URL, 'https://api.test')
    assert.ok(!('ADAMANT_SESSION' in env))
  })

  it('says which terminal this is, and gives a Dock launch a UTF-8 locale', () => {
    const bare = terminalEnvironment({ ...input, base: { PATH: '/usr/bin' } })
    assert.equal(bare.TERM_PROGRAM, 'Adamant')
    assert.equal(bare.TERM_PROGRAM_VERSION, '0.1.0')
    assert.equal(bare.COLORTERM, 'truecolor')
    assert.equal(bare.LANG, 'en_US.UTF-8')
    const odd = terminalEnvironment({ ...input, base: {}, locale: 'x; rm -rf' })
    assert.equal(odd.LANG, 'en_US.UTF-8')
    const windows = terminalEnvironment({ ...input, base: {}, platform: 'win32' })
    assert.ok(!('LANG' in windows))
  })

  it('drops the app’s variables whatever their case on Windows', () => {
    const env = terminalEnvironment({
      ...input,
      platform: 'win32',
      base: { Adamant_Api_Url: 'x', Path: 'C:\\Windows' },
    })
    assert.deepEqual(
      Object.keys(env).filter((name) => /adamant/i.test(name)),
      [],
    )
    assert.equal(env.Path, 'C:\\Windows')
  })
})

describe('what Settings may add to a request', () => {
  it('accepts well-formed variables and treats nothing as none', () => {
    assert.deepEqual(terminalEnvArgument({ EDITOR: 'vim', _X1: '' }), { EDITOR: 'vim', _X1: '' })
    assert.deepEqual(terminalEnvArgument(null), {})
    assert.deepEqual(terminalEnvArgument(undefined), {})
  })

  it('refuses names a shell cannot use, values that are not text, and too many', () => {
    for (const bad of [{ '1X': 'a' }, { 'A B': 'a' }, { 'A=B': 'a' }, { '': 'a' }, { A: 1 }]) {
      assert.throws(() => terminalEnvArgument(bad))
    }
    assert.throws(() => terminalEnvArgument({ A: 'x\0y' }))
    assert.throws(() => terminalEnvArgument(['A=b']))
    assert.throws(() => terminalEnvArgument('A=b'))
    const many = Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`V${i}`, 'x']))
    assert.throws(() => terminalEnvArgument(many), /at most 64/)
  })

  it('takes a short list of arguments, and null or an empty list for the defaults', () => {
    assert.deepEqual(terminalArgsArgument(['-l', '-i']), ['-l', '-i'])
    assert.equal(terminalArgsArgument(null), null)
    assert.equal(terminalArgsArgument([]), null)
    assert.equal(terminalArgsArgument(['', '']), null)
    assert.throws(() => terminalArgsArgument('-l'))
    assert.throws(() => terminalArgsArgument(['-l', 3]))
    assert.throws(() => terminalArgsArgument(['a\0b']))
    assert.throws(() => terminalArgsArgument(Array.from({ length: 33 }, () => '-x')))
  })

  it('reads a shell id as text to look up, never as something to run', () => {
    assert.equal(shellIdArgument(null), null)
    assert.equal(shellIdArgument('zsh'), 'zsh')
    assert.throws(() => shellIdArgument(''))
    assert.throws(() => shellIdArgument(['zsh']))
  })
})

describe('the smaller arguments', () => {
  it('accepts a grid a PTY can take and nothing else', () => {
    assert.deepEqual(terminalSizeArgument(120, 40), { cols: 120, rows: 40 })
    for (const [cols, rows] of [
      [0, 24],
      [80, 0],
      [80.5, 24],
      [Number.NaN, 24],
      [Number.POSITIVE_INFINITY, 24],
      [100_000, 24],
      ['80', 24],
      [80, null],
    ]) {
      assert.equal(terminalSizeArgument(cols, rows), null)
    }
  })

  it('makes a title one line of plain text, and nothing into no title', () => {
    assert.equal(terminalTitleArgument('  api server  '), 'api server')
    assert.equal(terminalTitleArgument('a\nb\x1b[31mc\x07'), 'a b [31mc')
    assert.equal(terminalTitleArgument('   '), null)
    assert.equal(terminalTitleArgument(null), null)
    assert.equal(terminalTitleArgument('x'.repeat(500))?.length, 80)
    assert.throws(() => terminalTitleArgument(7))
  })

  it('takes ids only in the shapes main uses', () => {
    const id = '3f2b8c1e-9d4a-4f6b-8a2c-1e5d7f9b0c3a'
    assert.equal(terminalIdArgument(id), id)
    assert.throws(() => terminalIdArgument(''))
    assert.throws(() => terminalIdArgument(12))
    assert.throws(() => terminalIdArgument('x'.repeat(65)))
    assert.equal(reusedTerminalIdArgument(null), null)
    assert.equal(reusedTerminalIdArgument(id), id)
    assert.throws(() => reusedTerminalIdArgument('../../etc/passwd'))
    assert.throws(() => reusedTerminalIdArgument('terminal-1'))
  })

  it('bounds one write, and drops what is not text', () => {
    assert.equal(terminalWriteArgument('ls\r'), 'ls\r')
    assert.equal(terminalWriteArgument(''), null)
    assert.equal(terminalWriteArgument(7), null)
    assert.equal(terminalWriteArgument('x'.repeat(MAX_WRITE_LENGTH + 1)), null)
    assert.equal(terminalWriteArgument('x'.repeat(MAX_WRITE_LENGTH))?.length, MAX_WRITE_LENGTH)
  })
})
