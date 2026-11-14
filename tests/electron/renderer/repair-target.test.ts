import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  findRepository,
  isSameRepository,
  parseRepairTarget,
  repairBlockedReason,
} from '../../../apps/desktop/src/renderer/lib/composer/repair-target.ts'

const SHA = '3f2a9c1d4e5b6a7088990a1b2c3d4e5f60718293'
const OTHER_SHA = 'a'.repeat(40)
const SHA_256 = 'b'.repeat(64)

describe('parseRepairTarget: a bare commit SHA', () => {
  it('reads a SHA that is the whole text, ignoring the whitespace a paste brings', () => {
    assert.deepEqual(parseRepairTarget(`  ${SHA}\n`), { sha: SHA, repository: null })
  })

  it('finds the SHA anywhere in a sentence', () => {
    const target = parseRepairTarget(`CI went red on ${SHA}, can you look?`)
    assert.equal(target.sha, SHA)
    assert.equal(target.repository, null)
  })

  it('lower-cases the SHA, the form the API stores', () => {
    assert.equal(parseRepairTarget(SHA.toUpperCase()).sha, SHA)
  })

  it('accepts a 64-character SHA-256 object name', () => {
    assert.equal(parseRepairTarget(SHA_256).sha, SHA_256)
  })

  it('rejects a short SHA: the API only takes a full one', () => {
    assert.equal(parseRepairTarget('3f2a9c1').sha, null)
    assert.equal(parseRepairTarget(SHA.slice(0, 39)).sha, null)
  })

  it('does not cut a commit out of a longer run of hex or a longer word', () => {
    assert.equal(parseRepairTarget(`${SHA}ab`).sha, null)
    assert.equal(parseRepairTarget(`build-${SHA}`).sha, SHA)
    assert.equal(parseRepairTarget(`x${SHA}`).sha, null)
    assert.equal(parseRepairTarget(`${SHA}z`).sha, null)
  })

  it('has nothing to say about text with no commit in it', () => {
    assert.deepEqual(parseRepairTarget(''), { sha: null, repository: null })
    assert.deepEqual(parseRepairTarget('the login test is flaky'), { sha: null, repository: null })
  })
})

describe('parseRepairTarget: a GitHub link', () => {
  it('reads the repository and the SHA from a commit link', () => {
    assert.deepEqual(parseRepairTarget(`https://github.com/acme/api/commit/${SHA}`), {
      sha: SHA,
      repository: { owner: 'acme', name: 'api' },
    })
  })

  it('reads a commit link with a query, a fragment or a .patch suffix', () => {
    for (const tail of ['?w=1', '#diff-0a1b', '.patch', '.diff', '/checks']) {
      const target = parseRepairTarget(`https://github.com/acme/api/commit/${SHA}${tail}`)
      assert.equal(target.sha, SHA, tail)
      assert.deepEqual(target.repository, { owner: 'acme', name: 'api' }, tail)
    }
  })

  it('reads the commit of a pull request, and a tree browsed at a commit', () => {
    const pull = parseRepairTarget(`https://github.com/acme/api/pull/42/commits/${SHA}`)
    assert.equal(pull.sha, SHA)
    assert.deepEqual(pull.repository, { owner: 'acme', name: 'api' })
    assert.equal(parseRepairTarget(`https://github.com/acme/api/tree/${SHA}/src`).sha, SHA)
  })

  it('accepts a link without a scheme, with www, and over http', () => {
    for (const prefix of ['', 'www.', 'http://', 'https://www.']) {
      const target = parseRepairTarget(`${prefix}github.com/acme/api/commit/${SHA}`)
      assert.deepEqual(target, { sha: SHA, repository: { owner: 'acme', name: 'api' } }, prefix)
    }
  })

  it('keeps dots, dashes and underscores in a repository name, and drops .git', () => {
    assert.deepEqual(parseRepairTarget('https://github.com/acme/web.app_v2-next').repository, {
      owner: 'acme',
      name: 'web.app_v2-next',
    })
    assert.deepEqual(parseRepairTarget('https://github.com/acme/api.git').repository, {
      owner: 'acme',
      name: 'api',
    })
  })

  it('does not take the full stop that ends a sentence as part of the name', () => {
    assert.deepEqual(parseRepairTarget('It is in https://github.com/acme/api.').repository, {
      owner: 'acme',
      name: 'api',
    })
  })

  it('names the repository of a link that carries no commit, such as an Actions run', () => {
    const target = parseRepairTarget('https://github.com/acme/api/actions/runs/123456')
    assert.equal(target.sha, null)
    assert.deepEqual(target.repository, { owner: 'acme', name: 'api' })
  })

  it('names the repository of a link with a short SHA, and still asks for a full one', () => {
    const target = parseRepairTarget('https://github.com/acme/api/commit/3f2a9c1')
    assert.equal(target.sha, null)
    assert.deepEqual(target.repository, { owner: 'acme', name: 'api' })
  })

  it('pairs a link that has no commit with a SHA pasted beside it', () => {
    const target = parseRepairTarget(`https://github.com/acme/api/actions/runs/1 ${SHA}`)
    assert.deepEqual(target, { sha: SHA, repository: { owner: 'acme', name: 'api' } })
  })

  it('prefers the SHA inside a link to a stray one earlier in the text', () => {
    const target = parseRepairTarget(`${OTHER_SHA} https://github.com/acme/api/commit/${SHA}`)
    assert.deepEqual(target, { sha: SHA, repository: { owner: 'acme', name: 'api' } })
  })

  it('prefers the link that carries a commit when the text holds two links', () => {
    const target = parseRepairTarget(
      `https://github.com/acme/docs and https://github.com/acme/api/commit/${SHA}`,
    )
    assert.deepEqual(target, { sha: SHA, repository: { owner: 'acme', name: 'api' } })
  })

  it('ignores hosts whose first two path segments are not a repository', () => {
    assert.equal(parseRepairTarget(`https://gist.github.com/acme/${SHA}`).repository, null)
    assert.equal(parseRepairTarget('https://api.github.com/repos/acme/api').repository, null)
    assert.equal(parseRepairTarget('https://notgithub.com/acme/api').repository, null)
    assert.equal(parseRepairTarget('https://gitlab.com/acme/api').repository, null)
  })
})

describe('findRepository', () => {
  const connected = [
    { id: 'r1', owner: 'acme', name: 'api', defaultBranch: 'main' },
    { id: 'r2', owner: 'Acme', name: 'Web', defaultBranch: 'trunk' },
  ]

  it('returns the connected repository a link names, with everything the caller passed in', () => {
    assert.deepEqual(findRepository(connected, { owner: 'acme', name: 'api' }), connected[0])
  })

  it('matches owner and name without regard to case, as GitHub does', () => {
    assert.equal(findRepository(connected, { owner: 'ACME', name: 'web' })?.id, 'r2')
    assert.ok(isSameRepository({ owner: 'a', name: 'B' }, { owner: 'A', name: 'b' }))
  })

  it('returns null for a repository that is not connected, and for no link at all', () => {
    assert.equal(findRepository(connected, { owner: 'acme', name: 'docs' }), null)
    assert.equal(findRepository(connected, { owner: 'other', name: 'api' }), null)
    assert.equal(findRepository(connected, null), null)
    assert.equal(findRepository([], { owner: 'acme', name: 'api' }), null)
  })

  it('selects the repository a pasted commit link points at', () => {
    const target = parseRepairTarget(`https://github.com/Acme/web/commit/${SHA}`)
    assert.equal(findRepository(connected, target.repository)?.id, 'r2')
  })

  it('treats two missing links as the same, and a missing one as different from a real one', () => {
    assert.ok(isSameRepository(null, null))
    assert.ok(!isSameRepository(null, { owner: 'acme', name: 'api' }))
    assert.ok(!isSameRepository({ owner: 'acme', name: 'api' }, { owner: 'acme', name: 'web' }))
  })
})

describe('repairBlockedReason', () => {
  it('lets a repository and a full SHA send', () => {
    assert.equal(repairBlockedReason({ hasRepository: true, sha: SHA, starting: false }), null)
  })

  it('asks for a repository before anything else', () => {
    const reason = 'Choose a repository'
    assert.equal(repairBlockedReason({ hasRepository: false, sha: null, starting: false }), reason)
    assert.equal(repairBlockedReason({ hasRepository: false, sha: SHA, starting: false }), reason)
    assert.equal(repairBlockedReason({ hasRepository: false, sha: SHA, starting: true }), reason)
  })

  it('then asks for a full commit SHA', () => {
    const reason = 'Paste a full 40-character commit SHA'
    assert.equal(repairBlockedReason({ hasRepository: true, sha: null, starting: false }), reason)
    assert.equal(repairBlockedReason({ hasRepository: true, sha: null, starting: true }), reason)
  })

  it('holds a second send while the first is starting', () => {
    assert.equal(
      repairBlockedReason({ hasRepository: true, sha: SHA, starting: true }),
      'Starting…',
    )
  })

  it('blocks exactly the text the parser finds no commit in', () => {
    const blocked = (text: string): string | null =>
      repairBlockedReason({
        hasRepository: true,
        sha: parseRepairTarget(text).sha,
        starting: false,
      })
    assert.equal(blocked(`https://github.com/acme/api/commit/${SHA}`), null)
    assert.equal(blocked(SHA), null)
    assert.equal(blocked('3f2a9c1'), 'Paste a full 40-character commit SHA')
    assert.equal(blocked(''), 'Paste a full 40-character commit SHA')
  })
})
