import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  detectProviders,
  isProviderBinary,
  providerBinaryNames,
  providerSearchDirs,
} from '../../apps/desktop/src/main/providers-detect.mts'
import { findCli } from '../../server/agent/providers/cli.ts'
import { cliHome, cliSearchDirs } from '../../server/agent/providers/cli-search.ts'
import { toolPath } from '../../apps/desktop/src/main/tool-path.mts'

describe('provider detection', () => {
  it('searches PATH first, then the install directories a GUI launch leaves out', () => {
    const dirs = providerSearchDirs({ PATH: '/usr/bin:/opt/homebrew/bin' }, '/Users/a', 'darwin')
    assert.deepEqual(dirs.slice(0, 2), ['/usr/bin', '/opt/homebrew/bin'])
    assert.ok(dirs.includes('/Users/a/.local/bin'))
    assert.ok(dirs.includes('/usr/local/bin'))
    assert.equal(new Set(dirs).size, dirs.length, 'no directory is searched twice')
  })

  it("gives a Finder-launched app Homebrew's folders, after its own PATH", () => {
    const launchd = '/usr/bin:/bin:/usr/sbin:/sbin'
    const dirs = toolPath({ PATH: launchd }, '/Users/a').split(':')
    assert.deepEqual(dirs.slice(0, 4), launchd.split(':'))
    assert.ok(dirs.includes('/opt/homebrew/bin'), 'gh and docker from Homebrew on Apple silicon')
    assert.ok(dirs.includes('/usr/local/bin'), 'Homebrew on Intel, and Docker Desktop')
  })

  it('survives an empty or missing PATH', () => {
    assert.ok(providerSearchDirs({}, '/home/a', 'linux').length > 0)
    assert.ok(!providerSearchDirs({ PATH: '' }, '/home/a', 'linux').includes(''))
  })

  it('splits PATH on ; and looks for a native .exe before an npm .cmd shim on Windows', () => {
    const dirs = providerSearchDirs(
      {
        PATH: 'C:\\a;C:\\b\\;"C:\\Program Files\\nodejs"\\',
        APPDATA: 'D:\\AppData\\Roaming',
        LOCALAPPDATA: 'D:\\AppData\\Local',
      },
      'C:\\Users\\a',
      'win32',
    )
    assert.deepEqual(dirs.slice(0, 3), ['C:\\a', 'C:\\b', 'C:\\Program Files\\nodejs'])
    assert.ok(dirs.includes('D:\\AppData\\Roaming\\npm'))
    assert.ok(dirs.includes('D:\\AppData\\Local\\Microsoft\\WinGet\\Links'))
    assert.ok(dirs.includes('C:\\Users\\a\\.local\\bin'))
    assert.ok(dirs.includes('C:\\Users\\a\\.claude\\local'))
    assert.deepEqual(providerBinaryNames('cursor', 'win32'), [
      'cursor-agent.exe',
      'cursor-agent.cmd',
      'cursor-agent',
    ])
    assert.deepEqual(providerBinaryNames('claude', 'darwin'), ['claude'])
  })

  it('finds Cursor as agent.exe only inside its install directory', () => {
    const present = new Set(['C:\\Users\\a\\.local\\bin\\agent.exe'])
    const found = detectProviders(
      ['cursor'],
      ['C:\\Windows', 'C:\\Users\\a\\.local\\bin'],
      'win32',
      (candidate) => present.has(candidate),
    )
    assert.deepEqual(found, [
      { id: 'cursor', installed: true, path: 'C:\\Users\\a\\.local\\bin\\agent.exe' },
    ])
  })

  it('accepts a Windows file when the Unix execute check fails', () => {
    assert.equal(
      isProviderBinary(
        'C:\\bin\\claude.exe',
        'win32',
        () => ({ isFile: () => true }),
        () => {
          throw new Error('EPERM')
        },
      ),
      true,
    )
    assert.equal(
      isProviderBinary(
        '/bin/claude',
        'darwin',
        () => ({ isFile: () => true }),
        () => {
          throw new Error('EACCES')
        },
      ),
      false,
    )
  })

  it('does not use an empty HOME as the Windows profile', () => {
    assert.equal(cliHome({ HOME: '', USERPROFILE: 'C:\\Users\\a' }, 'C:\\fallback'), 'C:\\Users\\a')
    assert.equal(
      cliHome({ HOME: '   ', USERPROFILE: 'C:\\Users\\a' }, 'C:\\fallback'),
      'C:\\Users\\a',
    )
    assert.equal(cliHome({ USERPROFILE: 'C:\\Users\\a' }, 'C:\\fallback'), 'C:\\Users\\a')
    assert.equal(cliHome({}, 'C:\\fallback'), 'C:\\fallback')
    const dirs = providerSearchDirs({ HOME: '' }, '', 'win32')
    assert.equal(
      dirs.some((dir) => dir.startsWith('\\') || dir.startsWith('/')),
      false,
    )
  })

  it('searches WinGet, Scoop, Codex, and Cursor where Windows installers write them', () => {
    const dirs = providerSearchDirs(
      {
        PATH: '',
        APPDATA: 'D:/Roaming',
        LOCALAPPDATA: 'D:/Local',
        ProgramFiles: 'D:\\Program Files',
        SCOOP: 'D:\\scoop',
      },
      'C:\\Users\\a',
      'win32',
    )
    assert.ok(dirs.includes('D:\\Roaming\\npm'))
    assert.ok(dirs.includes('D:\\Local\\Microsoft\\WinGet\\Links'))
    assert.ok(dirs.includes('D:\\Program Files\\WinGet\\Links'))
    assert.ok(dirs.includes('D:\\scoop\\shims'))
    assert.ok(dirs.includes('D:\\Local\\Programs\\claude'))
    assert.ok(dirs.includes('D:\\Local\\Programs\\claude\\bin'))
    assert.ok(dirs.includes('D:\\Local\\Programs\\OpenAI\\Codex\\bin'))
    assert.ok(dirs.includes('D:\\Local\\OpenAI\\Codex\\bin'))
    assert.ok(dirs.includes('D:\\Local\\cursor-agent'))
    assert.deepEqual(
      dirs,
      cliSearchDirs(
        {
          PATH: '',
          APPDATA: 'D:/Roaming',
          LOCALAPPDATA: 'D:/Local',
          ProgramFiles: 'D:\\Program Files',
          SCOOP: 'D:\\scoop',
        },
        'C:\\Users\\a',
        'win32',
      ),
    )
  })

  it('normalizes quoted, trailing-separator, and mixed-slash Windows PATH entries', () => {
    const dirs = providerSearchDirs(
      { PATH: 'C:/Program Files/nodejs/;"C:\\Tools\\bin"\\' },
      'C:\\Users\\a',
      'win32',
    )
    assert.equal(dirs[0], 'C:\\Program Files\\nodejs')
    assert.equal(dirs[1], 'C:\\Tools\\bin')
    const present = new Set(['C:\\Program Files\\nodejs\\claude.exe'])
    const exists = (candidate: string) => present.has(candidate)
    for (const dir of [
      'C:\\Program Files\\nodejs\\',
      '"C:\\Program Files\\nodejs"',
      'C:/Program Files/nodejs/',
    ]) {
      const found = detectProviders(['claude'], [dir], 'win32', exists)
      assert.equal(found[0]?.path, 'C:\\Program Files\\nodejs\\claude.exe', dir)
    }
  })

  it('finds Cursor agent.exe in the Windows installer directory', () => {
    const dirs = providerSearchDirs(
      { PATH: '', LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local' },
      'C:\\Users\\a',
      'win32',
    )
    const present = new Set(['C:\\Users\\a\\AppData\\Local\\cursor-agent\\agent.exe'])
    const found = detectProviders(['cursor'], dirs, 'win32', (candidate) => present.has(candidate))
    assert.equal(found[0]?.path, 'C:\\Users\\a\\AppData\\Local\\cursor-agent\\agent.exe')
  })

  it('findCli uses USERPROFILE when HOME is empty and the same Windows candidates', () => {
    const seen: string[] = []
    findCli('claude', { HOME: '', USERPROFILE: 'C:\\Users\\a', PATH: '' }, (candidate) => {
      seen.push(candidate)
      return false
    })
    assert.equal(
      seen.some(
        (candidate) =>
          candidate.startsWith('/.local') ||
          candidate.startsWith('\\.local') ||
          candidate.startsWith('\\AppData'),
      ),
      false,
    )
    assert.ok(seen.some((candidate) => candidate.includes('C:\\Users\\a')))
    const env = {
      PATH: 'C:/Program Files/nodejs/',
      HOME: 'C:\\Users\\a',
      LOCALAPPDATA: 'D:\\Local',
      APPDATA: 'D:\\Roaming',
    }
    assert.equal(
      findCli(
        'claude',
        env,
        (candidate) => candidate === 'C:\\Program Files\\nodejs\\claude.exe',
        'win32',
      ),
      'C:\\Program Files\\nodejs\\claude.exe',
    )
    assert.equal(
      findCli(
        'cursor',
        env,
        (candidate) => candidate === 'D:\\Local\\cursor-agent\\agent.exe',
        'win32',
      ),
      'D:\\Local\\cursor-agent\\agent.exe',
    )
    assert.equal(
      findCli(
        'codex',
        env,
        (candidate) => candidate === 'D:\\Local\\Programs\\OpenAI\\Codex\\bin\\codex.exe',
        'win32',
      ),
      'D:\\Local\\Programs\\OpenAI\\Codex\\bin\\codex.exe',
    )
  })

  it('does not treat an unrelated agent.exe on PATH as Cursor', () => {
    const present = new Set(['C:\\Windows\\agent.exe'])
    const found = detectProviders(['cursor'], ['C:\\Windows'], 'win32', (candidate) =>
      present.has(candidate),
    )
    assert.equal(found[0]?.installed, false)
  })

  it('reports the first directory that holds each binary', () => {
    const present = new Set(['/b/claude', '/c/claude', '/c/cursor-agent'])
    const found = detectProviders(['claude', 'codex', 'cursor'], ['/a', '/b', '/c'], 'linux', (p) =>
      present.has(p),
    )
    assert.deepEqual(found, [
      { id: 'claude', installed: true, path: '/b/claude' },
      { id: 'codex', installed: false, path: null },
      { id: 'cursor', installed: true, path: '/c/cursor-agent' },
    ])
  })
})
