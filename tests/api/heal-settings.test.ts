import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { Hono } from 'hono'
import {
  DEFAULT_REPOSITORY_HEAL_SETTINGS,
  HEAL_WINDOW_MS,
  RepositoryHealSettingsSchema,
  healAllowance,
  type RepositoryHealSettings,
  type RepositoryHealStatus,
} from '@adamant/contract'
import { type AuthVariables } from '../../server/api/middleware/auth.ts'
import { createRepositoryHealSettingsRoute } from '../../server/api/routes/repositoryHealSettings.ts'
import { type createRepositoryHealSettingsStore } from '../../server/api/services/repositoryHealSettings.ts'

const now = new Date('2026-11-11T12:00:00.000Z')
const hoursAgo = (hours: number) => new Date(now.getTime() - hours * 60 * 60 * 1000)
const on = { automatic: true, maxHealsPerDay: 3 }

describe('healAllowance', () => {
  it('starts new repositories with healing on', () => {
    assert.equal(DEFAULT_REPOSITORY_HEAL_SETTINGS.automatic, true)
    assert.equal(healAllowance(DEFAULT_REPOSITORY_HEAL_SETTINGS, [], now).allowed, true)
  })

  it('refuses a heal while healing is switched off', () => {
    assert.deepEqual(
      healAllowance({ ...DEFAULT_REPOSITORY_HEAL_SETTINGS, automatic: false }, [], now),
      {
        allowed: false,
        reason: 'stopped',
        used: 0,
        nextHealAt: null,
      },
    )
  })

  it('allows heals under the limit', () => {
    assert.deepEqual(healAllowance(on, [hoursAgo(1), hoursAgo(2)], now), {
      allowed: true,
      used: 2,
      nextHealAt: null,
    })
  })

  it('stops at the limit and frees a slot 24 hours after the oldest counted run', () => {
    const result = healAllowance(on, [hoursAgo(1), hoursAgo(20), hoursAgo(5)], now)
    assert.equal(result.allowed, false)
    assert.equal(result.allowed ? null : result.reason, 'daily-limit')
    assert.equal(result.used, 3)
    assert.deepEqual(result.nextHealAt, new Date(hoursAgo(20).getTime() + HEAL_WINDOW_MS))
  })

  it('waits for enough runs to leave the window when the limit was lowered', () => {
    const times = [hoursAgo(1), hoursAgo(2), hoursAgo(3), hoursAgo(4)]
    const result = healAllowance({ automatic: true, maxHealsPerDay: 2 }, times, now)
    assert.equal(result.used, 4)
    assert.deepEqual(result.nextHealAt, new Date(hoursAgo(2).getTime() + HEAL_WINDOW_MS))
  })

  it('ignores runs older than the window', () => {
    const result = healAllowance(on, [hoursAgo(24), hoursAgo(30), hoursAgo(1)], now)
    assert.deepEqual(result, { allowed: true, used: 1, nextHealAt: null })
  })

  it('bounds the daily limit between 1 and 20', () => {
    const settings = (maxHealsPerDay: number) => ({
      automatic: true,
      modelSettings: {},
      maxHealsPerDay,
    })
    assert.equal(RepositoryHealSettingsSchema.safeParse(settings(0)).success, false)
    assert.equal(RepositoryHealSettingsSchema.safeParse(settings(21)).success, false)
    assert.equal(RepositoryHealSettingsSchema.safeParse(settings(2.5)).success, false)
    assert.equal(RepositoryHealSettingsSchema.safeParse(settings(1)).success, true)
    assert.equal(RepositoryHealSettingsSchema.safeParse(settings(20)).success, true)
  })
})

const userId = '00000000-0000-0000-0000-000000000001'
const repositoryId = '00000000-0000-4000-8000-000000000002'

type Store = ReturnType<typeof createRepositoryHealSettingsStore>

function statusOf(settings: RepositoryHealSettings, canManage: boolean): RepositoryHealStatus {
  return { ...settings, repositoryId, healsLast24h: 0, nextHealAt: null, canManage }
}

function fakeStore(canManage: boolean) {
  let saved: RepositoryHealSettings = DEFAULT_REPOSITORY_HEAL_SETTINGS
  const writes: RepositoryHealSettings[] = []
  const store: Store = {
    read: async () => statusOf(saved, canManage),
    readAll: async () => [statusOf(saved, canManage)],
    canManage: async () => canManage,
    write: async (_id, settings) => {
      writes.push(settings)
      saved = settings
      return settings
    },
    stopAll: async () => (canManage ? 1 : 0),
  }
  return { store, writes }
}

function appFor(store: Store) {
  const app = new Hono<{ Variables: AuthVariables }>()
  app.use(async (c, next) => {
    c.set('userId', userId)
    c.set('sessionId', 'session-1')
    await next()
  })
  app.route('/', createRepositoryHealSettingsRoute(store))
  return app
}

const put = (body: unknown) => ({
  method: 'PUT',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

describe('repository heal settings routes', () => {
  it('lists every repository with its status', async () => {
    const response = await appFor(fakeStore(true).store).request('/repositories/heal-settings')
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), {
      repositories: [statusOf(DEFAULT_REPOSITORY_HEAL_SETTINGS, true)],
    })
  })

  it('stops healing on every repository the user manages', async () => {
    const response = await appFor(fakeStore(true).store).request(
      '/repositories/heal-settings/stop-all',
      { method: 'POST' },
    )
    assert.deepEqual(await response.json(), { stopped: 1 })
  })

  it('saves settings and returns the status', async () => {
    const { store, writes } = fakeStore(true)
    const settings = { automatic: true, modelSettings: {}, maxHealsPerDay: 5 }
    const response = await appFor(store).request(
      `/repositories/${repositoryId}/heal-settings`,
      put(settings),
    )
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), statusOf(settings, true))
    assert.deepEqual(writes, [settings])
  })

  it('rejects a daily limit outside 1 to 20 and status fields in the body', async () => {
    const { store, writes } = fakeStore(true)
    const app = appFor(store)
    const path = `/repositories/${repositoryId}/heal-settings`
    for (const maxHealsPerDay of [0, 21]) {
      const response = await app.request(
        path,
        put({ automatic: true, modelSettings: {}, maxHealsPerDay }),
      )
      assert.equal(response.status, 400)
    }
    const status = statusOf(DEFAULT_REPOSITORY_HEAL_SETTINGS, true)
    assert.equal((await app.request(path, put(status))).status, 400)
    assert.deepEqual(writes, [])
  })

  it('refuses users who do not manage the installation', async () => {
    const { store, writes } = fakeStore(false)
    const response = await appFor(store).request(
      `/repositories/${repositoryId}/heal-settings`,
      put({ automatic: true, modelSettings: {}, maxHealsPerDay: 3 }),
    )
    assert.equal(response.status, 403)
    assert.deepEqual(writes, [])
  })

  it('rejects an invalid repository id', async () => {
    const response = await appFor(fakeStore(true).store).request(
      '/repositories/not-a-uuid/heal-settings',
    )
    assert.equal(response.status, 400)
  })
})
