import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  MAX_ACCOUNT_REPOS,
  connectedRepositoryId,
  installPermissionsUrl,
  parseGhRepo,
  parseGhRepoLines,
} from '../../apps/desktop/src/main/github-account-repos.mts'

describe('parseGhRepo', () => {
  it('reads the flat object gh --jq prints', () => {
    assert.deepEqual(
      parseGhRepo({
        id: 1367024500,
        owner: 'vaishcodescape',
        owner_id: 42,
        name: 'adamant',
        private: true,
        admin: true,
      }),
      {
        id: '1367024500',
        owner: 'vaishcodescape',
        ownerId: '42',
        name: 'adamant',
        private: true,
        admin: true,
      },
    )
  })

  it('reads an api.github.com repository and treats the viewer as its admin', () => {
    assert.deepEqual(
      parseGhRepo({
        id: '7',
        name: 'public-repo',
        private: false,
        owner: { login: 'Octocat', id: 1 },
        viewerLogin: 'octocat',
      }),
      {
        id: '7',
        owner: 'Octocat',
        ownerId: '1',
        name: 'public-repo',
        private: false,
        admin: true,
      },
    )
  })

  it('drops a row that is not a repository', () => {
    assert.equal(parseGhRepo(null), null)
    assert.equal(parseGhRepo({ id: 1, name: '../secret', owner: 'octocat', owner_id: 1 }), null)
    assert.equal(parseGhRepo({ id: 1, name: 'ok.git', owner: 'octocat', owner_id: 1 }), null)
    assert.equal(parseGhRepo({ id: 0, name: 'ok', owner: 'octocat', owner_id: 1 }), null)
  })
})

describe('parseGhRepoLines', () => {
  it('skips a blank or broken line and stops at the cap', () => {
    const line = JSON.stringify({
      id: 1,
      owner: 'octocat',
      owner_id: 2,
      name: 'repo',
      private: false,
      admin: false,
    })
    const text = ['', 'not json', line, '{"id":1}'].join('\n')
    assert.equal(parseGhRepoLines(text).length, 1)
    const many = Array.from({ length: MAX_ACCOUNT_REPOS + 5 }, () => line).join('\n')
    assert.equal(parseGhRepoLines(many).length, MAX_ACCOUNT_REPOS)
  })
})

describe('installPermissionsUrl', () => {
  it('preselects the account and the repository', () => {
    assert.equal(
      installPermissionsUrl('adamant-ci', '42', '7'),
      'https://github.com/apps/adamant-ci/installations/new/permissions?suggested_target_id=42&repository_ids%5B%5D=7',
    )
  })

  it('refuses a slug or an id that would change the URL', () => {
    assert.equal(installPermissionsUrl('Adamant', '42', '7'), null)
    assert.equal(installPermissionsUrl('../apps', '42', '7'), null)
    assert.equal(installPermissionsUrl('adamant-ci', '42', '7&x=1'), null)
  })
})

describe('connectedRepositoryId', () => {
  it('matches the full name without caring about case', () => {
    const connected = new Map([['octocat/adamant', 'repo-1']])
    assert.equal(connectedRepositoryId({ owner: 'Octocat', name: 'Adamant' }, connected), 'repo-1')
    assert.equal(connectedRepositoryId({ owner: 'octocat', name: 'other' }, connected), null)
  })
})
