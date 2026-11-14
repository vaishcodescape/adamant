import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { installBrowserStubs } from '../../helpers/renderer-env.ts'

installBrowserStubs()
const SRC = '../../../apps/desktop/src/renderer'
const { seedLocalSettings } = await import(`${SRC}/lib/persist/local-settings-storage.ts`)
// Seeded with a saved file a person could have edited by hand, before the store reads it.
seedLocalSettings(
  {
    'adamant:settings': JSON.stringify({
      state: {
        terminalShell: 'fish',
        terminalShellArgs: ['-l', 7, 'two\nlines', '--init-file=x'],
        terminalEnv: { NODE_ENV: 'test', '9LIVES': 'no', GOOD_ONE: 3, EMPTY: '' },
      },
      version: 1,
    }),
  },
  { setLocalSetting: async () => {} },
)
const {
  ENVIRONMENT_VARIABLE_LIMIT,
  SHELL_ARGUMENT_LIMIT,
  environmentNameError,
  environmentValueError,
  hasEdgeWhitespace,
  readTerminalEnv,
  readTerminalShell,
  readTerminalShellArgs,
  savedShellArgs,
  shellArgumentError,
  withEnvironmentVariable,
  withoutEnvironmentVariable,
} = await import(`${SRC}/lib/shell/shell-settings.ts`)
const { useSettingsStore } = await import(`${SRC}/stores/settings/settings-store.ts`)

describe('startup arguments', () => {
  it('accepts an ordinary flag and refuses what cannot be one argument', () => {
    assert.equal(shellArgumentError('-l'), null)
    assert.equal(shellArgumentError('--init-file=/tmp/a b'), null)
    assert.match(shellArgumentError('') ?? '', /Enter an argument/)
    assert.match(shellArgumentError('a\nb') ?? '', /line break/)
    assert.match(shellArgumentError('x'.repeat(300)) ?? '', /at most/)
  })

  it('reads anything that is not a list of arguments as "the shell’s own defaults"', () => {
    assert.equal(readTerminalShellArgs(undefined), null)
    assert.equal(readTerminalShellArgs('-l'), null)
    // The terminal starts a shell given no arguments with its defaults, so none is saved as null.
    assert.equal(readTerminalShellArgs([]), null)
    assert.equal(readTerminalShellArgs([7, '']), null)
    assert.equal(savedShellArgs([]), null)
    assert.deepEqual(savedShellArgs(['-l']), ['-l'])
  })

  it('keeps only well-formed arguments, up to the cap', () => {
    assert.deepEqual(readTerminalShellArgs(['-l', 7, '', 'a\u0000b', '-i']), ['-l', '-i'])
    const many = Array.from({ length: 40 }, (_unused, index) => `--flag-${index}`)
    assert.equal(readTerminalShellArgs(many)?.length, SHELL_ARGUMENT_LIMIT)
  })
})

describe('environment variable names and values', () => {
  it('accepts shell-style names and refuses the rest', () => {
    assert.equal(environmentNameError('NODE_ENV', []), null)
    assert.equal(environmentNameError('_private1', []), null)
    assert.match(environmentNameError('', []) ?? '', /Enter a name/)
    assert.match(environmentNameError('9LIVES', []) ?? '', /starts with a letter/)
    assert.match(environmentNameError('MY-VAR', []) ?? '', /starts with a letter/)
    assert.match(environmentNameError('A B', []) ?? '', /starts with a letter/)
    assert.match(environmentNameError('PATH=1', []) ?? '', /starts with a letter/)
  })

  it('refuses a name the table already holds', () => {
    assert.match(environmentNameError('NODE_ENV', ['NODE_ENV']) ?? '', /already set/)
    // Names are case-sensitive, as they are to a shell.
    assert.equal(environmentNameError('node_env', ['NODE_ENV']), null)
  })

  it('accepts an empty value and refuses a line break', () => {
    assert.equal(environmentValueError(''), null)
    assert.equal(environmentValueError('https://proxy.example:8080'), null)
    assert.match(environmentValueError('a\nb') ?? '', /line break/)
    assert.match(environmentValueError('x'.repeat(5000)) ?? '', /at most/)
  })

  it('notices spaces at either end of a value', () => {
    assert.equal(hasEdgeWhitespace(' x'), true)
    assert.equal(hasEdgeWhitespace('x '), true)
    assert.equal(hasEdgeWhitespace('a b'), false)
    assert.equal(hasEdgeWhitespace(''), false)
  })
})

describe('the variables table', () => {
  const table = { A: '1', B: '2', C: '3' }

  it('adds a new variable at the end', () => {
    assert.deepEqual(Object.entries(withEnvironmentVariable(table, null, 'D', '4')), [
      ['A', '1'],
      ['B', '2'],
      ['C', '3'],
      ['D', '4'],
    ])
  })

  it('changes a value in place', () => {
    assert.deepEqual(Object.entries(withEnvironmentVariable(table, 'B', 'B', 'two')), [
      ['A', '1'],
      ['B', 'two'],
      ['C', '3'],
    ])
  })

  it('renames a variable without moving its row', () => {
    assert.deepEqual(Object.entries(withEnvironmentVariable(table, 'A', 'ALPHA', '1')), [
      ['ALPHA', '1'],
      ['B', '2'],
      ['C', '3'],
    ])
  })

  it('removes one variable and leaves the rest', () => {
    assert.deepEqual(withoutEnvironmentVariable(table, 'B'), { A: '1', C: '3' })
    assert.deepEqual(withoutEnvironmentVariable(table, 'missing'), table)
  })

  it('reads back only well-formed names with text values, up to the cap', () => {
    assert.deepEqual(readTerminalEnv({ NODE_ENV: 'test', '9LIVES': 'no', N: 3, E: '' }), {
      NODE_ENV: 'test',
      E: '',
    })
    assert.deepEqual(readTerminalEnv(['A=1']), {})
    assert.deepEqual(readTerminalEnv(null), {})
    const many = Object.fromEntries(
      Array.from({ length: 100 }, (_unused, index) => [`VAR_${index}`, 'x']),
    )
    assert.equal(Object.keys(readTerminalEnv(many)).length, ENVIRONMENT_VARIABLE_LIMIT)
  })
})

describe('the saved shell', () => {
  it('is an id, or null for the system default', () => {
    assert.equal(readTerminalShell('zsh'), 'zsh')
    assert.equal(readTerminalShell(''), null)
    assert.equal(readTerminalShell(undefined), null)
    assert.equal(readTerminalShell(42), null)
    assert.equal(readTerminalShell('zsh:/opt/homebrew/bin'), 'zsh:/opt/homebrew/bin')
    assert.equal(readTerminalShell('x'.repeat(5000)), null)
  })
})

describe('the settings store', () => {
  it('reads a hand-edited file back as well-formed shell settings', () => {
    const state = useSettingsStore.getState()
    assert.equal(state.terminalShell, 'fish')
    assert.deepEqual(state.terminalShellArgs, ['-l', '--init-file=x'])
    assert.deepEqual(state.terminalEnv, { NODE_ENV: 'test', EMPTY: '' })
  })

  it('saves what the page sets under the names the terminal reads', () => {
    const store = useSettingsStore.getState()
    store.setTerminalShell(null)
    store.setTerminalShellArgs(null)
    store.setTerminalEnv({ HTTPS_PROXY: 'http://localhost:3128' })
    const state = useSettingsStore.getState()
    assert.equal(state.terminalShell, null)
    assert.equal(state.terminalShellArgs, null)
    assert.deepEqual(state.terminalEnv, { HTTPS_PROXY: 'http://localhost:3128' })
  })
})
