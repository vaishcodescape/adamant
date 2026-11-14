import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  AVATAR_MAX_BYTES,
  avatarDataUrl,
  githubAvatarUrl,
  githubLogin,
  isAvatarHost,
} from '../../apps/desktop/src/main/avatar.mts'

describe('githubAvatarUrl', () => {
  it('builds the public avatar URL of a login', () => {
    assert.equal(githubAvatarUrl('octo-cat', 96), 'https://github.com/octo-cat.png?size=96')
  })

  it('refuses a name that could change the path or the host', () => {
    for (const name of ['', '../etc', 'a/b', 'a b', 'a?b=c', 'a#b', '-lead', 'trail-', 'a--b']) {
      assert.equal(githubAvatarUrl(name, 96), null, name)
    }
    assert.equal(githubAvatarUrl('a'.repeat(40), 96), null)
  })
})

describe('githubLogin', () => {
  it('reads the login out of the stored github_ key', () => {
    assert.equal(githubLogin('github_octocat'), 'octocat')
    assert.equal(githubLogin('octocat'), 'octocat')
  })

  it('refuses the stored key itself and anything that is not a login', () => {
    assert.equal(githubLogin('github_'), null)
    assert.equal(githubLogin('github_not a login'), null)
    assert.equal(githubAvatarUrl('github_octocat', 96), null)
  })
})

describe('isAvatarHost', () => {
  it('accepts GitHub and its image host over https only', () => {
    assert.equal(isAvatarHost('https://avatars.githubusercontent.com/u/1?v=4'), true)
    assert.equal(isAvatarHost('https://github.com/octo-cat.png'), true)
    assert.equal(isAvatarHost('http://avatars.githubusercontent.com/u/1'), false)
    assert.equal(isAvatarHost('https://avatars.githubusercontent.com.evil.test/u/1'), false)
    assert.equal(isAvatarHost('not a url'), false)
  })
})

describe('avatarDataUrl', () => {
  const pixel = new Uint8Array([137, 80, 78, 71])

  it('wraps a small image as a data URL', () => {
    assert.equal(avatarDataUrl('image/png', pixel), 'data:image/png;base64,iVBORw==')
    assert.equal(
      avatarDataUrl('IMAGE/JPEG; charset=binary', pixel),
      'data:image/jpeg;base64,iVBORw==',
    )
  })

  it('refuses anything that is not a small image', () => {
    assert.equal(avatarDataUrl('text/html', pixel), null)
    assert.equal(avatarDataUrl('image/svg+xml', pixel), null)
    assert.equal(avatarDataUrl(null, pixel), null)
    assert.equal(avatarDataUrl('image/png', new Uint8Array(0)), null)
    assert.equal(avatarDataUrl('image/png', new Uint8Array(AVATAR_MAX_BYTES + 1)), null)
  })
})
