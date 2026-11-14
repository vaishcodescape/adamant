import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { mayDecideHitl } from '../../server/api/services/hitl-access.ts'

const USER = '00000000-0000-4000-8000-000000000001'
const OTHER = '00000000-0000-4000-8000-000000000002'

describe('who may decide a heal', () => {
  it('allows the person who started the run', () => {
    assert.equal(
      mayDecideHitl({
        userId: USER,
        createdByUserId: USER,
        accountGithubId: null,
        installedByGithubId: null,
        githubUserIds: [],
      }),
      true,
    )
  })

  it('refuses a webhook heal, which has no creator, for a signed-in stranger', () => {
    assert.equal(
      mayDecideHitl({
        userId: USER,
        createdByUserId: null,
        accountGithubId: 100,
        installedByGithubId: 200,
        githubUserIds: ['999'],
      }),
      false,
    )
  })

  it('allows the installation account and the person who installed the App', () => {
    assert.equal(
      mayDecideHitl({
        userId: USER,
        createdByUserId: null,
        accountGithubId: 100,
        installedByGithubId: 200,
        githubUserIds: ['100'],
      }),
      true,
    )
    assert.equal(
      mayDecideHitl({
        userId: USER,
        createdByUserId: null,
        accountGithubId: 100,
        installedByGithubId: 200,
        githubUserIds: ['200'],
      }),
      true,
    )
  })

  it('refuses a missing creator when the installation is not linked to a GitHub account', () => {
    assert.equal(
      mayDecideHitl({
        userId: OTHER,
        createdByUserId: null,
        accountGithubId: null,
        installedByGithubId: null,
        githubUserIds: ['100'],
      }),
      false,
    )
  })

  it('does not treat another user who started the run as this user', () => {
    assert.equal(
      mayDecideHitl({
        userId: USER,
        createdByUserId: OTHER,
        accountGithubId: null,
        installedByGithubId: null,
        githubUserIds: [],
      }),
      false,
    )
  })
})
