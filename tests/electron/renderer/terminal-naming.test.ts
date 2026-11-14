import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  splitArguments,
  terminalShellSettings,
} from '../../../apps/desktop/src/renderer/lib/terminal/shell-settings.ts'
import {
  terminalDirectoryName,
  terminalExitSummary,
  terminalTitle,
} from '../../../apps/desktop/src/renderer/lib/terminal/terminal-title.ts'
import { installBrowserStubs } from '../../helpers/renderer-env.ts'

installBrowserStubs()
const SRC = '../../../apps/desktop/src/renderer'
const { seedLocalSettings } = await import(`${SRC}/lib/persist/local-settings-storage.ts`)
// Seeded before the store module loads, as main.tsx does; the writer never touches disk.
seedLocalSettings({}, { setLocalSetting: async () => {} })
const { parseRememberedTerminals, rememberTerminals, useTerminalMemoryStore } = await import(
  `${SRC}/stores/terminal/terminal-memory-store.ts`
)

const info = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  title: null,
  launchCwd: '/Users/a/code/api',
  cwd: '/Users/a/code/api',
  process: 'zsh',
  shell: 'zsh',
  status: 'running',
  exitCode: null,
  signal: null,
  cols: 80,
  rows: 24,
  createdAt: 0,
  ...overrides,
})

describe('what a terminal is called', () => {
  const base = { title: null, cwd: '/Users/a/code/api', process: null, shell: 'zsh' }

  it('uses the name the user gave it before anything else', () => {
    assert.equal(terminalTitle({ ...base, title: '  Dev server ', process: 'node' }), 'Dev server')
  })

  it('names it after its folder and the program in its foreground', () => {
    assert.equal(terminalTitle({ ...base, process: 'vim' }), 'api · vim')
    assert.equal(terminalTitle({ ...base, cwd: '/tmp/build/', process: 'make' }), 'build · make')
  })

  it('falls back to the shell when no program is known, as for an exited terminal', () => {
    assert.equal(terminalTitle(base), 'api · zsh')
    assert.equal(terminalTitle({ ...base, title: '   ' }), 'api · zsh')
  })

  it('still has a name when the folder or everything is unknown', () => {
    assert.equal(terminalTitle({ ...base, cwd: null, process: 'top' }), 'top')
    assert.equal(terminalTitle({ title: null, cwd: null, process: null, shell: null }), 'Terminal')
  })

  it('reads the last part of a path on either kind of system', () => {
    assert.equal(terminalDirectoryName('/'), '/')
    assert.equal(terminalDirectoryName('C:\\Users\\a\\code'), 'code')
    assert.equal(terminalDirectoryName('C:\\'), 'C:\\')
    assert.equal(terminalDirectoryName(''), null)
    assert.equal(terminalDirectoryName(null), null)
  })

  it('says how a shell ended', () => {
    assert.equal(
      terminalExitSummary({ exitCode: 0, signal: null }),
      'The shell exited with code 0.',
    )
    assert.equal(
      terminalExitSummary({ exitCode: 127, signal: null }),
      'The shell exited with code 127.',
    )
    assert.equal(
      terminalExitSummary({ exitCode: 0, signal: 9 }),
      'The shell was ended by signal 9.',
    )
  })
})

describe('reading the shell settings', () => {
  it('means the login shell and its usual arguments when Settings has nothing', () => {
    assert.deepEqual(terminalShellSettings({}), { shellId: null, args: null, env: {} })
    assert.deepEqual(
      terminalShellSettings({ terminalShell: null, terminalShellArgs: [], terminalEnv: {} }),
      { shellId: null, args: null, env: {} },
    )
    assert.equal(terminalShellSettings({ terminalShell: 'default' }).shellId, null)
    assert.equal(terminalShellSettings({ terminalShell: '  ' }).shellId, null)
  })

  it('passes on the chosen shell id, and arguments kept as a list or as a line', () => {
    assert.equal(
      terminalShellSettings({ terminalShell: 'fish:/opt/homebrew/bin' }).shellId,
      'fish:/opt/homebrew/bin',
    )
    assert.deepEqual(terminalShellSettings({ terminalShellArgs: ['-l', '', '-i'] }).args, [
      '-l',
      '-i',
    ])
    assert.deepEqual(terminalShellSettings({ terminalShellArgs: '-l  -i' }).args, ['-l', '-i'])
    assert.deepEqual(
      terminalShellSettings({ terminalShell: 'bash', terminalShellArgs: { bash: ['--norc'] } })
        .args,
      ['--norc'],
    )
  })

  it('keeps a quoted argument whole', () => {
    assert.deepEqual(splitArguments(`-c "echo hi" --name='a b' plain`), [
      '-c',
      'echo hi',
      '--name=a b',
      'plain',
    ])
    assert.deepEqual(splitArguments('   '), [])
    assert.deepEqual(splitArguments('""'), [''])
  })

  it('reads variables from a table, a map or NAME=value lines', () => {
    const expected = { EDITOR: 'vim', EMPTY: '' }
    assert.deepEqual(
      terminalShellSettings({
        terminalEnv: [
          { key: 'EDITOR', value: 'vim' },
          { name: 'EMPTY', value: '' },
          { key: '', value: 'row still being typed' },
          { key: 'OFF', value: '1', enabled: false },
        ],
      }).env,
      expected,
    )
    assert.deepEqual(terminalShellSettings({ terminalEnv: expected }).env, expected)
    assert.deepEqual(
      terminalShellSettings({ terminalEnv: 'EDITOR=vim\nEMPTY=\nnot a pair' }).env,
      expected,
    )
    assert.deepEqual(
      terminalShellSettings({
        terminalEnv: [
          ['EDITOR', 'vim'],
          ['EMPTY', ''],
        ],
      }).env,
      expected,
    )
  })

  it('shrugs off values of the wrong kind instead of failing', () => {
    assert.deepEqual(
      terminalShellSettings({ terminalShell: 7, terminalShellArgs: 7, terminalEnv: 7 }),
      { shellId: null, args: null, env: {} },
    )
    assert.deepEqual(terminalShellSettings({ terminalEnv: { A: 1, B: 'ok' } }).env, { B: 'ok' })
  })
})

describe('remembering terminals between sessions', () => {
  it('records each terminal’s name, folder and shell', () => {
    const remembered = rememberTerminals({}, [info('a', { title: 'Dev' }), info('b')])
    assert.deepEqual(remembered, {
      a: { title: 'Dev', cwd: '/Users/a/code/api', shell: 'zsh' },
      b: { title: null, cwd: '/Users/a/code/api', shell: 'zsh' },
    })
  })

  it('hands back the same object when a report says nothing new, so nothing is saved', () => {
    const first = rememberTerminals({}, [info('a')])
    assert.equal(rememberTerminals(first, [info('a', { process: 'vim', cwd: '/tmp' })]), first)
    assert.notEqual(rememberTerminals(first, [info('a', { title: 'Renamed' })]), first)
  })

  it('keeps a terminal that has left the list, until newer ones push it out', () => {
    let remembered = rememberTerminals({}, [info('old')])
    remembered = rememberTerminals(remembered, [])
    assert.ok('old' in remembered)
    for (let index = 0; index < 40; index += 1) {
      remembered = rememberTerminals(remembered, [info(`t${index}`)])
    }
    assert.ok(!('old' in remembered))
    assert.ok(Object.keys(remembered).length <= 32)
    assert.ok('t39' in remembered)
  })

  it('keeps only saved entries of the right shape', () => {
    assert.deepEqual(
      parseRememberedTerminals({
        good: { title: 'Dev', cwd: '/a', shell: 'zsh' },
        untitled: { title: 7, cwd: '/b' },
        noFolder: { title: 'x', cwd: '' },
        junk: 'text',
      }),
      {
        good: { title: 'Dev', cwd: '/a', shell: 'zsh' },
        untitled: { title: null, cwd: '/b', shell: '' },
      },
    )
    assert.deepEqual(parseRememberedTerminals('nonsense'), {})
  })

  it('forgets a terminal that was closed on purpose', () => {
    const store = useTerminalMemoryStore.getState()
    store.remember([info('a'), info('b')])
    store.forget('a')
    assert.deepEqual(Object.keys(useTerminalMemoryStore.getState().remembered), ['b'])
  })
})
