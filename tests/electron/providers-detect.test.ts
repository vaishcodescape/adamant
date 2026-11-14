import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  detectProviders,
  providerBinaryNames,
  providerSearchDirs,
} from '../../apps/desktop/src/main/providers-detect.mts'

describe('provider detection', () => {
  it('searches PATH first, then the install directories a GUI launch leaves out', () => {
    const dirs = providerSearchDirs({ PATH: '/usr/bin:/opt/homebrew/bin' }, '/Users/a', 'darwin')
    assert.deepEqual(dirs.slice(0, 2), ['/usr/bin', '/opt/homebrew/bin'])
    assert.ok(dirs.includes('/Users/a/.local/bin'))
    assert.ok(dirs.includes('/usr/local/bin'))
    assert.equal(new Set(dirs).size, dirs.length, 'no directory is searched twice')
  })

  it('survives an empty or missing PATH', () => {
    assert.ok(providerSearchDirs({}, '/home/a', 'linux').length > 0)
    assert.ok(!providerSearchDirs({ PATH: '' }, '/home/a', 'linux').includes(''))
  })

  it('splits PATH on ; and looks for a native .exe before an npm .cmd shim on Windows', () => {
    const dirs = providerSearchDirs({ PATH: 'C:\\a;C:\\b' }, 'C:\\Users\\a', 'win32')
    assert.deepEqual(dirs.slice(0, 2), ['C:\\a', 'C:\\b'])
    assert.deepEqual(providerBinaryNames('cursor', 'win32'), [
      'cursor-agent.exe',
      'cursor-agent.cmd',
      'cursor-agent',
    ])
    assert.deepEqual(providerBinaryNames('claude', 'darwin'), ['claude'])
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
