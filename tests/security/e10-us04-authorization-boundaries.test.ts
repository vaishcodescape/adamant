import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { describe, it } from 'node:test'
import { Hono } from 'hono'
import { createAuthMiddleware } from '../../server/api/middleware/auth.ts'
import { createRunsRoute } from '../../server/api/routes/runs.ts'
import { createRepositoryHealSettingsRoute } from '../../server/api/routes/repositoryHealSettings.ts'
import { createSecurityRoute } from '../../server/api/routes/security.ts'
import { createMemoryRunApiStore } from '../../server/api/services/runStore.ts'
import { mayDecideHitl } from '../../server/api/services/hitl-access.ts'

const ALICE = '00000000-0000-4000-8000-0000000000a1'
const BOB = '00000000-0000-4000-8000-0000000000b2'
const OBSERVER = '00000000-0000-4000-8000-0000000000c3'

describe('E10 US-04 — Authorization boundary tests across API, UI/control & HITL', () => {
  it('enforces unauthenticated 401, invisible 404, non-controller 403, and suspended local revocation across run routes', async () => {
    let suspendedForAlice = false
    const store = createMemoryRunApiStore({
      canView: (userId, entry) => {
        if (userId === OBSERVER) return true
        if (userId === ALICE && suspendedForAlice) return false
        return entry.userId === userId
      },
      canControl: (userId, entry) => {
        if (userId === ALICE && suspendedForAlice) return false
        return entry.userId === userId
      },
    })

    const auth = createAuthMiddleware({
      authenticate: async (token) => {
        if (token === 'tok-alice') return { sessionId: 's-a', userId: ALICE }
        if (token === 'tok-bob') return { sessionId: 's-b', userId: BOB }
        if (token === 'tok-observer') return { sessionId: 's-c', userId: OBSERVER }
        return null
      },
    })
    const app = new Hono()
    app.route('/runs', createRunsRoute(store, auth))

    // 1. Unauthenticated callers get 401.
    assert.equal((await app.request('/runs')).status, 401)
    assert.equal((await app.request('/runs/some-id/stop', { method: 'POST' })).status, 401)

    // 2. Reserved keys are refused even for authenticated users.
    for (const key of ['conflict:123', 'security:456']) {
      const res = await app.request('/runs', {
        method: 'POST',
        headers: { ADAMANT_SESSION: 'tok-alice', 'idempotency-key': key },
        body: JSON.stringify({
          repositoryId: 'repo-alice',
          sourceSha: 'a'.repeat(40),
        }),
      })
      assert.equal(res.status, 400)
    }

    // Create a local run owned by ALICE.
    const createRes = await app.request('/runs', {
      method: 'POST',
      headers: { ADAMANT_SESSION: 'tok-alice', 'idempotency-key': 'k-local-1' },
      body: JSON.stringify({
        repositoryId: 'repo-alice',
        sourceSha: 'a'.repeat(40),
        execution: 'local',
      }),
    })
    assert.equal(createRes.status, 202)
    const { run } = (await createRes.json()) as { run: { id: string } }

    // 3. Unrelated BOB cannot read or mutate ALICE's run (404 invisibility).
    assert.equal(
      (await app.request(`/runs/${run.id}`, { headers: { ADAMANT_SESSION: 'tok-bob' } })).status,
      404,
    )
    for (const suffix of ['stop', 'escalate', 'resume']) {
      const res = await app.request(`/runs/${run.id}/${suffix}`, {
        method: 'POST',
        headers: { ADAMANT_SESSION: 'tok-bob' },
        body: JSON.stringify({ reason: 'unauthorized' }),
      })
      assert.equal(res.status, 404)
    }

    // 4. Read-only OBSERVER can view run (200) but cannot stop or escalate (403 forbidden).
    assert.equal(
      (await app.request(`/runs/${run.id}`, { headers: { ADAMANT_SESSION: 'tok-observer' } }))
        .status,
      200,
    )
    assert.equal(
      (
        await app.request(`/runs/${run.id}/stop`, {
          method: 'POST',
          headers: { ADAMANT_SESSION: 'tok-observer' },
        })
      ).status,
      403,
    )
    assert.equal(
      (
        await app.request(`/runs/${run.id}/escalate`, {
          method: 'POST',
          headers: { ADAMANT_SESSION: 'tok-observer' },
          body: JSON.stringify({ reason: 'takeover' }),
        })
      ).status,
      403,
    )

    // 5. Suspending ALICE's installation immediately blocks local patch/event/kind mutation (404).
    suspendedForAlice = true
    const patch = 'diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-a\n+b\n'
    const candidateHash = createHash('sha256').update(patch).digest('hex')
    assert.equal(
      (
        await app.request(`/runs/${run.id}/publish`, {
          method: 'POST',
          headers: { ADAMANT_SESSION: 'tok-alice' },
          body: JSON.stringify({ patch, candidateHash }),
        })
      ).status,
      404,
    )
    assert.equal(
      (
        await app.request(`/runs/${run.id}/events`, {
          method: 'POST',
          headers: { ADAMANT_SESSION: 'tok-alice' },
          body: JSON.stringify({
            events: [{ eventType: 'run.step', payload: { summary: 'x' } }],
          }),
        })
      ).status,
      404,
    )
    assert.equal(
      (
        await app.request(`/runs/${run.id}/kind`, {
          method: 'POST',
          headers: { ADAMANT_SESSION: 'tok-alice' },
          body: JSON.stringify({ kind: 'cd' }),
        })
      ).status,
      404,
    )
  })

  it('denies cross-user repository heal-settings modifications with 403 and fails closed on anonymous HITL', async () => {
    assert.equal(
      mayDecideHitl({
        userId: BOB,
        createdByUserId: null,
        accountGithubId: 10,
        installedByGithubId: 20,
        githubUserIds: ['999'],
      }),
      false,
    )

    const repoId = '00000000-0000-4000-8000-000000000999'
    const settingsRoute = createRepositoryHealSettingsRoute({
      readAll: async () => [],
      stopAll: async () => 0,
      read: async (uid: string, id: string) =>
        uid === BOB && id === repoId
          ? {
              repositoryId: repoId,
              autoHealEnabled: false,
              canManage: false,
              healTarget: 'worker',
            }
          : null,
      canManage: async (uid: string) => uid === ALICE,
      write: async () => {
        throw new Error('Must not write when canManage returns false')
      },
    } as never)

    const app = new Hono()
    app.use(
      '*',
      createAuthMiddleware({
        authenticate: async (token) =>
          token === 'tok-bob' ? { sessionId: 's-b', userId: BOB } : null,
      }),
    )
    app.route('/', settingsRoute)
    app.route(
      '/',
      createSecurityRoute({
        db: {} as never,
        findRepository: async (uid, id) =>
          uid === ALICE && id === repoId ? { id: repoId, defaultBranch: 'main' } : null,
      }),
    )

    const putRes = await app.request(`/repositories/${repoId}/heal-settings`, {
      method: 'PUT',
      headers: { ADAMANT_SESSION: 'tok-bob', 'content-type': 'application/json' },
      body: JSON.stringify({ automatic: true, modelSettings: {}, maxHealsPerDay: 5 }),
    })
    assert.equal(putRes.status, 403)

    const secRes = await app.request(`/repositories/${repoId}/vulnerabilities`, {
      headers: { ADAMANT_SESSION: 'tok-bob' },
    })
    assert.equal(secRes.status, 404)
  })
})
