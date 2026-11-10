import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createActivityRoute } from '../../server/api/routes/activity.ts'
import {
  createActivityService,
  type ActivityEvent,
} from '../../server/api/services/activityService.ts'
import { readGithubRepositoryAccess } from '../../server/api/services/repositoryAccess.ts'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })

describe('reading a user’s repository access from GitHub', () => {
  const stub = (routes: (url: string) => Response) => {
    const calls: { url: string; auth: string | null }[] = []
    const fetchProvider = (async (input: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers)
      calls.push({ url: input, auth: headers.get('authorization') })
      return routes(input)
    }) as unknown as typeof globalThis.fetch
    return { calls, fetchProvider }
  }

  it('collects the repositories of every installation', async () => {
    const { calls, fetchProvider } = stub((url) => {
      if (url.includes('/installations/1/')) return json({ repositories: [{ id: 10 }, { id: 11 }] })
      if (url.includes('/installations/2/')) return json({ repositories: [{ id: 20 }] })
      return json({ installations: [{ id: 1 }, { id: 2 }] })
    })

    assert.deepEqual(await readGithubRepositoryAccess(fetchProvider, 'tok'), [10, 11, 20])
    assert.equal(calls[0]?.auth, 'Bearer tok')
  })

  it('reads every page', async () => {
    const full = Array.from({ length: 100 }, (_, index) => ({ id: index }))
    const { fetchProvider } = stub((url) => {
      if (url.includes('/installations/1/')) {
        return json({ repositories: /[?&]page=1$/.test(url) ? full : [{ id: 500 }] })
      }
      return json({ installations: [{ id: 1 }] })
    })

    const ids = await readGithubRepositoryAccess(fetchProvider, 'tok')
    assert.equal(ids?.length, 101)
    assert.ok(ids?.includes(500))
  })

  it('answers null, not an empty list, when GitHub does not answer in full', async () => {
    const refused = stub(() => json({ message: 'nope' }, 403))
    assert.equal(await readGithubRepositoryAccess(refused.fetchProvider, 'tok'), null)

    const partly = stub((url) =>
      url.includes('/repositories') ? json({}, 502) : json({ installations: [{ id: 1 }] }),
    )
    assert.equal(await readGithubRepositoryAccess(partly.fetchProvider, 'tok'), null)

    const broken = stub(() => {
      throw new Error('network down')
    })
    assert.equal(await readGithubRepositoryAccess(broken.fetchProvider, 'tok'), null)
  })

  it('answers an empty list when GitHub says there is nothing', async () => {
    const { fetchProvider } = stub(() => json({ installations: [] }))
    assert.deepEqual(await readGithubRepositoryAccess(fetchProvider, 'tok'), [])
  })
})

describe('activity visibility', () => {
  const event = (id: string): ActivityEvent => ({
    id,
    type: 'audit:run.queued',
    timestamp: new Date().toISOString(),
    payload: { runId: id },
  })

  const read = async (response: Response) => {
    const reader = response.body?.getReader()
    assert.ok(reader)
    const decoder = new TextDecoder()
    let text = ''
    for (;;) {
      const chunk = await Promise.race([
        reader.read(),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 150)),
      ])
      if (chunk === null || chunk.done) break
      text += decoder.decode(chunk.value)
    }
    await reader.cancel().catch(() => {})
    return text
  }

  const withUser = (route: ReturnType<typeof createActivityRoute>, userId?: string) => {
    return route.request('/', {}, userId ? { userId } : {})
  }

  it('shows nothing when visibility cannot be worked out', async () => {
    const service = createActivityService()
    service.publish(event('secret-run'))
    const route = createActivityRoute(service, {
      visibility: async () => {
        throw new Error('database down')
      },
    })
    const original = console.error
    console.error = () => {}
    try {
      assert.equal((await read(await withUser(route))).includes('secret-run'), false)
    } finally {
      console.error = original
    }
  })

  it('shows nothing to a connection with no user', async () => {
    const service = createActivityService()
    service.publish(event('secret-run'))
    const route = createActivityRoute(service, { visibility: async (_u, events) => [...events] })
    assert.equal((await read(await withUser(route))).includes('secret-run'), false)
  })
})
