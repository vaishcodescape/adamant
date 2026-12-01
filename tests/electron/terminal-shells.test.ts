import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  defaultShellArgs,
  detectShells,
  fileCanRun,
  parseEtcShells,
  resolveShell,
  type ShellProbe,
} from '../../apps/desktop/src/main/terminal/shells.mts'

/** A machine that has exactly the given files, with `links` resolving one path to another. */
function machine(
  files: readonly string[],
  overrides: Partial<ShellProbe> & { links?: Record<string, string> } = {},
): ShellProbe {
  const present = new Set(files)
  const links = overrides.links ?? {}
  return {
    platform: 'darwin',
    env: {},
    accountShell: null,
    etcShells: null,
    isExecutable: (path) => present.has(path),
    realPath: (path) => links[path] ?? path,
    ...overrides,
  }
}

describe('whether a shell file can be started', () => {
  const file = (path: string) => ({
    isFile: () => path.endsWith('.exe') || path.startsWith('/bin/'),
  })

  it('accepts a Windows file when the Unix execute check fails', () => {
    assert.equal(
      fileCanRun('C:\\Windows\\System32\\cmd.exe', 'win32', file, () => {
        throw new Error('EPERM')
      }),
      true,
    )
  })

  it('refuses a Mac file the execute check rejects, and a path that is not a file', () => {
    assert.equal(
      fileCanRun('/bin/zsh', 'darwin', file, () => {
        throw new Error('EACCES')
      }),
      false,
    )
    assert.equal(
      fileCanRun(
        'C:\\Windows',
        'win32',
        () => ({ isFile: () => false }),
        () => {},
      ),
      false,
    )
  })
})

describe('shell detection on macOS and Linux', () => {
  it('puts the login shell from the environment first and marks it the default', () => {
    const shells = detectShells(
      machine(['/bin/zsh', '/bin/bash', '/bin/sh'], { env: { SHELL: '/bin/bash' } }),
    )
    assert.deepEqual(
      shells.map((shell) => [shell.id, shell.path, shell.isDefault]),
      [
        ['bash', '/bin/bash', true],
        ['zsh', '/bin/zsh', false],
        ['sh', '/bin/sh', false],
      ],
    )
  })

  it('falls back to the account shell, then the platform shell, when SHELL names nothing', () => {
    const files = ['/bin/zsh', '/bin/bash', '/usr/bin/fish']
    const fromAccount = detectShells(
      machine(files, { env: { SHELL: '/gone/zsh' }, accountShell: '/usr/bin/fish' }),
    )
    assert.equal(fromAccount.find((shell) => shell.isDefault)?.path, '/usr/bin/fish')
    assert.equal(detectShells(machine(files)).find((shell) => shell.isDefault)?.path, '/bin/zsh')
    const linux = detectShells(machine(files, { platform: 'linux' }))
    assert.equal(linux.find((shell) => shell.isDefault)?.path, '/bin/bash')
  })

  it('never offers a relative SHELL or one that is not on disk', () => {
    const shells = detectShells(machine(['/bin/sh'], { env: { SHELL: 'zsh' } }))
    assert.deepEqual(
      shells.map((shell) => shell.path),
      ['/bin/sh'],
    )
    assert.deepEqual(detectShells(machine([])), [])
  })

  it('adds what /etc/shells lists, skipping comments and what is missing', () => {
    const etcShells = '# shells\n/bin/zsh\n\n/opt/local/bin/xonsh\n/bin/ksh\nnot-a-path\n'
    assert.deepEqual(parseEtcShells(etcShells), ['/bin/zsh', '/opt/local/bin/xonsh', '/bin/ksh'])
    const shells = detectShells(machine(['/bin/zsh', '/bin/ksh'], { etcShells }))
    assert.deepEqual(
      shells.map((shell) => shell.id),
      ['zsh', 'ksh'],
    )
  })

  it('lists one file once when /bin is a link to /usr/bin', () => {
    const shells = detectShells(
      machine(['/bin/bash', '/usr/bin/bash'], {
        platform: 'linux',
        links: { '/bin/bash': '/usr/bin/bash' },
      }),
    )
    assert.deepEqual(
      shells.map((shell) => shell.path),
      ['/bin/bash'],
    )
  })

  it('keeps two names for one file apart, since a shell behaves by the name it is run as', () => {
    const shells = detectShells(
      machine(['/bin/sh', '/bin/dash'], {
        platform: 'linux',
        etcShells: '/bin/dash\n',
        links: { '/bin/sh': '/bin/dash' },
      }),
    )
    assert.deepEqual(shells.map((shell) => shell.id).sort(), ['dash', 'sh'])
  })

  it('gives a second copy of a shell its own id and tells the two apart in the label', () => {
    const shells = detectShells(machine(['/bin/bash', '/opt/homebrew/bin/bash']))
    assert.deepEqual(
      shells.map((shell) => [shell.id, shell.label]),
      [
        ['bash', 'bash (/bin)'],
        ['bash:/opt/homebrew/bin', 'bash (/opt/homebrew/bin)'],
      ],
    )
  })

  it('keeps `bash` meaning the system bash when the login shell is another bash', () => {
    const shells = detectShells(
      machine(['/bin/bash', '/opt/homebrew/bin/bash'], {
        env: { SHELL: '/opt/homebrew/bin/bash' },
      }),
    )
    assert.equal(resolveShell(shells, 'bash')?.path, '/bin/bash')
    assert.equal(resolveShell(shells, null)?.path, '/opt/homebrew/bin/bash')
  })
})

describe('shell detection on Windows', () => {
  const env = {
    SystemRoot: 'C:\\Windows',
    ComSpec: 'C:\\Windows\\System32\\cmd.exe',
    ProgramFiles: 'C:\\Program Files',
    Path: 'C:\\Windows;C:\\Tools',
  }

  it('finds the usual programs and uses the command processor as the default', () => {
    const shells = detectShells(
      machine(
        [
          'C:\\Windows\\System32\\cmd.exe',
          'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
          'C:\\Tools\\pwsh.exe',
          'C:\\Program Files\\Git\\bin\\bash.exe',
        ],
        { platform: 'win32', env },
      ),
    )
    assert.deepEqual(
      shells.map((shell) => [shell.id, shell.isDefault]),
      [
        ['pwsh', false],
        ['powershell', false],
        ['cmd', true],
        ['git-bash', false],
      ],
    )
    assert.equal(resolveShell(shells, 'pwsh')?.path, 'C:\\Tools\\pwsh.exe')
  })

  it('does not trust a ComSpec that points at some other program', () => {
    const shells = detectShells(
      machine(['C:\\Evil\\run.exe', 'C:\\Windows\\System32\\cmd.exe'], {
        platform: 'win32',
        env: { ...env, ComSpec: 'C:\\Evil\\run.exe' },
      }),
    )
    assert.deepEqual(
      shells.map((shell) => shell.path),
      ['C:\\Windows\\System32\\cmd.exe'],
    )
  })
})

describe('choosing the shell for a request', () => {
  const shells = detectShells(machine(['/bin/zsh', '/bin/bash'], { env: { SHELL: '/bin/zsh' } }))

  it('resolves an id from the list, and null to the login shell', () => {
    assert.equal(resolveShell(shells, 'bash')?.path, '/bin/bash')
    assert.equal(resolveShell(shells, null)?.path, '/bin/zsh')
  })

  it('refuses anything that is not an id from the list, a path included', () => {
    assert.equal(resolveShell(shells, '/bin/bash'), null)
    assert.equal(resolveShell(shells, '/usr/bin/osascript'), null)
    assert.equal(resolveShell(shells, 'zsh; rm -rf ~'), null)
    assert.equal(resolveShell([], null), null)
  })
})

describe('default shell arguments', () => {
  it('starts the common shells as login shells so a Dock launch still reads the profile', () => {
    assert.deepEqual(defaultShellArgs('/bin/zsh', 'darwin'), ['-l'])
    assert.deepEqual(defaultShellArgs('/opt/homebrew/bin/fish', 'darwin'), ['-l'])
    assert.deepEqual(defaultShellArgs('/usr/bin/bash', 'linux'), ['-l'])
  })

  it('passes nothing to a program it does not know', () => {
    assert.deepEqual(defaultShellArgs('/usr/local/bin/nu', 'darwin'), [])
    assert.deepEqual(defaultShellArgs('C:\\Windows\\System32\\cmd.exe', 'win32'), [])
    assert.deepEqual(defaultShellArgs('C:\\Program Files\\Git\\bin\\bash.exe', 'win32'), [
      '--login',
      '-i',
    ])
  })
})
