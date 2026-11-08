import assert from 'node:assert/strict'
import { randomInt, randomUUID } from 'node:crypto'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { eq, inArray, sql } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { createServerApp } from '../../server/api/server.ts'
import { createActivityService } from '../../server/api/services/activityService.ts'
import { saveRepositoryAccess } from '../../server/api/services/repositoryAccess.ts'
import {
  auditEvents,
  createDb,
  githubInstallations,
  repositories,
  runs,
  userIdentities,
  userRepositoryAccess,
  users,
  webhookDeliveries,
  type Db,
} from '../../server/db/client.ts'

/** Runs only against a scratch database, named by ADAMANT_TEST_DATABASE_URL. */
const url = process.env.ADAMANT_TEST_DATABASE_URL

describe(
  'one customer cannot see another',
  { skip: url ? false : 'ADAMANT_TEST_DATABASE_URL is not set' },
  () => {
    let database: Db | undefined
    const db = () => {
      if (!database) throw new Error('The database is not open')
      return database
    }
    const created = {
      users: [] as string[],
      installations: [] as string[],
      repositories: [] as string[],
      deliveries: [] as string[],
    }

    before(async () => {
      database = createDb(url ?? '')
      await migrate(database, {
        migrationsFolder: path.resolve(import.meta.dirname, '../../server/db/drizzle'),
      })
    })

    after(async () => {
      await db()
        .delete(webhookDeliveries)
        .where(inArray(webhookDeliveries.githubDeliveryId, created.deliveries))
      await db().delete(runs).where(inArray(runs.repositoryId, created.repositories))
      await db().delete(repositories).where(inArray(repositories.id, created.repositories))
      await db()
        .delete(githubInstallations)
        .where(inArray(githubInstallations.id, created.installations))
      await db().delete(users).where(inArray(users.id, created.users))
      await db().$client.end()
    })

    const newUser = async (identity?: { provider: 'github' | 'google'; id: string }) => {
      const id = randomUUID()
      await db()
        .insert(users)
        .values({ id, username: `u-${id}` })
      created.users.push(id)
      if (identity) {
        await db()
          .insert(userIdentities)
          .values({ userId: id, provider: identity.provider, providerUserId: identity.id })
      }
      return id
    }

    const newRepo = async (accountGithubId: number | null = null) => {
      const [installation] = await db()
        .insert(githubInstallations)
        .values({
          githubInstallationId: randomInt(1, 2 ** 40),
          accountLogin: 'acme',
          accountType: 'Organization',
          accountGithubId,
        })
        .returning({ id: githubInstallations.id })
      if (!installation) throw new Error('no installation')
      created.installations.push(installation.id)
      const githubRepoId = randomInt(1, 2 ** 40)
      const name = `repo-${githubRepoId}`
      const [repo] = await db()
        .insert(repositories)
        .values({ installationId: installation.id, githubRepoId, owner: 'acme', name })
        .returning({ id: repositories.id })
      if (!repo) throw new Error('no repository')
      created.repositories.push(repo.id)
      return { id: repo.id, githubRepoId, name, installationId: installation.id }
    }

    const newRun = async (repositoryId: string, createdByUserId: string | null = null) => {
      const id = randomUUID()
      await db()
        .insert(runs)
        .values({
          id,
          repositoryId,
          createdByUserId,
          sourceSha: 'a'.repeat(40),
          targetBranch: `adamant/${id}`,
          status: 'failed',
        })
      await db().insert(auditEvents).values({ runId: id, eventType: 'run.queued' })
      return id
    }

    /** The real API, signed in as whoever the token names. */
    const api = () => {
      const activityService = createActivityService({ database: db() })
      const app = createServerApp(undefined, {
        database: db(),
        activityService,
        oauthConfig: {},
        authenticate: async (token) => ({ sessionId: 's', userId: token }),
      })
      return (userId: string, target: string) =>
        app.request(target, { headers: { Authorization: `Bearer ${userId}` } })
    }

    /** History is replayed oldest first, so the newest row marks the end of it. */
    const feedUntil = async (
      request: ReturnType<typeof api>,
      userId: string,
      lastEvent: string,
    ) => {
      const response = await request(userId, '/activity')
      const reader = response.body?.getReader()
      assert.ok(reader)
      const decoder = new TextDecoder()
      let text = ''
      const deadline = Date.now() + 20_000
      while (!text.includes(lastEvent) && Date.now() < deadline) {
        const chunk = await Promise.race([
          reader.read(),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), deadline - Date.now())),
        ])
        if (chunk === null || chunk.done) break
        text += decoder.decode(chunk.value)
      }
      await reader.cancel().catch(() => {})
      return text
    }

    const listedRuns = async (request: ReturnType<typeof api>, userId: string) => {
      const body = (await (await request(userId, '/runs')).json()) as { runs: { id: string }[] }
      return body.runs.map((run) => run.id)
    }
    const listedRepos = async (request: ReturnType<typeof api>, userId: string) => {
      const body = (await (await request(userId, '/github/repositories')).json()) as {
        repositories: { name: string }[]
      }
      return body.repositories.map((repo) => repo.name)
    }

    it('keeps every route apart, including the live feed', async () => {
      const alice = await newUser({ provider: 'github', id: String(randomInt(1, 2 ** 40)) })
      const bob = await newUser({ provider: 'github', id: String(randomInt(1, 2 ** 40)) })
      const aliceRepo = await newRepo()
      const bobRepo = await newRepo()
      await saveRepositoryAccess(db(), alice, [aliceRepo.githubRepoId])
      await saveRepositoryAccess(db(), bob, [bobRepo.githubRepoId])
      const aliceRun = await newRun(aliceRepo.id)
      const bobRun = await newRun(bobRepo.id)
      const bobDelivery = randomUUID()
      created.deliveries.push(bobDelivery)
      await db().insert(webhookDeliveries).values({
        githubDeliveryId: bobDelivery,
        eventType: 'workflow_run',
        repositoryId: bobRepo.id,
        installationId: bobRepo.installationId,
      })

      const request = api()
      const aliceSees = await listedRuns(request, alice)
      assert.ok(aliceSees.includes(aliceRun))
      assert.equal(aliceSees.includes(bobRun), false, '/runs')

      assert.equal((await request(alice, `/runs/${aliceRun}`)).status, 200)
      assert.equal((await request(alice, `/runs/${bobRun}`)).status, 404, '/runs/:id')

      const repos = await listedRepos(request, alice)
      assert.ok(repos.includes(aliceRepo.name))
      assert.equal(repos.includes(bobRepo.name), false, '/github/repositories')

      const status = (name: string) => `/github/installations/status?owner=acme&name=${name}`
      assert.equal((await request(alice, status(aliceRepo.name))).status, 200)
      assert.equal((await request(alice, status(bobRepo.name))).status, 404, 'status')

      await db().insert(auditEvents).values({ runId: aliceRun, eventType: 'run.feed_end' })
      const feed = await feedUntil(request, alice, 'run.feed_end')
      assert.ok(feed.includes('run.feed_end'), 'the replay reached the end')
      assert.ok(feed.includes(aliceRun), 'alice sees her own run on the feed')
      assert.equal(feed.includes(bobRun), false, 'the feed leaked another run')
      assert.equal(feed.includes(bobDelivery), false, 'the feed leaked another delivery')
    })

    it('refuses to start a heal on a repository the caller cannot access', async () => {
      const alice = await newUser({ provider: 'github', id: String(randomInt(1, 2 ** 40)) })
      const theirs = await newRepo()
      const app = createServerApp(undefined, {
        database: db(),
        activityService: createActivityService({ database: db() }),
        oauthConfig: {},
        authenticate: async (token) => ({ sessionId: 's', userId: token }),
      })
      const response = await app.request('/runs', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${alice}`,
          'content-type': 'application/json',
          'idempotency-key': randomUUID(),
        },
        body: JSON.stringify({ repositoryId: theirs.id, sourceSha: 'a'.repeat(40) }),
      })
      assert.equal(response.status, 404)
      const started = await db().select().from(runs).where(eq(runs.repositoryId, theirs.id))
      assert.equal(started.length, 0)
    })

    it('stops counting a list after 7 days', async () => {
      const alice = await newUser({ provider: 'github', id: String(randomInt(1, 2 ** 40)) })
      const repo = await newRepo()
      await saveRepositoryAccess(db(), alice, [repo.githubRepoId])
      const run = await newRun(repo.id)
      const request = api()
      assert.ok((await listedRuns(request, alice)).includes(run))

      await db()
        .update(userRepositoryAccess)
        .set({ syncedAt: sql`now() - interval '8 days'` })
        .where(eq(userRepositoryAccess.userId, alice))
      assert.equal((await listedRuns(request, alice)).includes(run), false)
    })

    it('shows a Google-only user just the runs they started', async () => {
      const carol = await newUser({ provider: 'google', id: randomUUID() })
      const repo = await newRepo()
      const hers = await newRun(repo.id, carol)
      const someoneElses = await newRun(repo.id)

      const seen = await listedRuns(api(), carol)
      assert.ok(seen.includes(hers))
      assert.equal(seen.includes(someoneElses), false)
    })

    it('counts the account the App is installed on, with no list saved', async () => {
      const githubId = randomInt(1, 2 ** 40)
      const owner = await newUser({ provider: 'github', id: String(githubId) })
      const repo = await newRepo(githubId)
      const run = await newRun(repo.id)
      const request = api()
      assert.ok((await listedRuns(request, owner)).includes(run))
      assert.ok((await listedRepos(request, owner)).includes(repo.name))
    })

    it('trusts whoever installed the App only while the install is new', async () => {
      const githubId = randomInt(1, 2 ** 40)
      const installer = await newUser({ provider: 'github', id: String(githubId) })
      const repo = await newRepo()
      await db()
        .update(githubInstallations)
        .set({ installedByGithubId: githubId })
        .where(eq(githubInstallations.id, repo.installationId))
      const request = api()
      assert.ok((await listedRepos(request, installer)).includes(repo.name))

      await db()
        .update(githubInstallations)
        .set({ createdAt: sql`now() - interval '8 days'` })
        .where(eq(githubInstallations.id, repo.installationId))
      assert.equal((await listedRepos(request, installer)).includes(repo.name), false)
    })

    it('replaces a saved list, so lost access goes at the next sign-in', async () => {
      const alice = await newUser({ provider: 'github', id: String(randomInt(1, 2 ** 40)) })
      const first = await newRepo()
      const second = await newRepo()
      await saveRepositoryAccess(db(), alice, [first.githubRepoId])
      await saveRepositoryAccess(db(), alice, [second.githubRepoId])
      const repos = await listedRepos(api(), alice)
      assert.ok(repos.includes(second.name))
      assert.equal(repos.includes(first.name), false)
    })
  },
)
