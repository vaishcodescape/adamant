import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { it } from 'node:test'

it('ignores late sign-in responses after replacement or cancellation', async (t) => {
  const client = new URL('../../apps/desktop/src/main/api-client.ts', import.meta.url).href
  const electron =
    'export const BrowserWindow = {getAllWindows: () => []}, shell = {openExternal: () => {throw Error("obsolete login opened a browser")}}'
  const session = 'export const loadToken = () => null, saveToken = () => {}, clearToken = () => {}'
  const hook = registerHooks({
    resolve(name, context, next) {
      if (context.parentURL === client) {
        const stub = name === 'electron' ? electron : name === './session-store' ? session : null
        if (stub)
          return { url: 'data:text/javascript,' + encodeURIComponent(stub), shortCircuit: true }
        if (name.endsWith('.mjs')) return next(name.replace(/\.mjs$/, '.mts'), context)
      }
      return next(name, context)
    },
  })
  t.after(() => hook.deregister())
  const api = await import(client)
  const requests: Array<(response: Response) => void> = []
  const fetch = t.mock.method(
    globalThis,
    'fetch',
    () => new Promise<Response>((resolve) => requests.push(resolve)),
  )
  const older = api.startGithubSignIn()
  const newer = api.startGithubSignIn()
  await new Promise<void>((resolve) => setImmediate(resolve))
  const [resolveFirst, resolveSecond] = requests
  assert.ok(resolveFirst && resolveSecond)
  const reply = () =>
    Response.json({
      loginId: 'test',
      pollSecret: 'fixture',
      userCode: 'TEST',
      beginPath: '/auth/github/cli/begin?test',
    })
  resolveFirst(reply())
  assert.equal((await older).state, 'signed-out')
  api.cancelSignIn()
  resolveSecond(reply())
  assert.equal((await newer).state, 'signed-out')
  assert.equal(fetch.mock.callCount(), 2)
})

it('discards a cancelled login and keeps old account reads separate from a new session', async (t) => {
  const client = new URL('../../apps/desktop/src/main/api-client.ts?session-test', import.meta.url)
    .href
  const adapters = new Map([
    [
      'electron',
      'export const BrowserWindow = {getAllWindows: () => []}, shell = {openExternal: async () => {}}',
    ],
    [
      './session-store',
      'let token = "old"; export const loadToken = async () => token, saveToken = async next => { token = next }, clearToken = async () => { const previous = token; token = null; return previous }',
    ],
    ['node:timers/promises', 'export const setTimeout = async () => {}'],
  ])
  const hook = registerHooks({
    resolve(name, context, next) {
      if (context.parentURL === client) {
        const stub = adapters.get(name)
        if (stub)
          return { url: 'data:text/javascript,' + encodeURIComponent(stub), shortCircuit: true }
        if (name.endsWith('.mjs')) return next(name.replace(/\.mjs$/, '.mts'), context)
      }
      return next(name, context)
    },
  })
  t.after(() => hook.deregister())
  const api = await import(client)
  const tick = () => new Promise<void>((resolve) => setImmediate(resolve))
  const delayedResponse = () => {
    let resolve: (response: Response) => void = () => assert.fail('Response was not initialized')
    const promise = new Promise<Response>((finish) => {
      resolve = finish
    })
    return { promise, resolve }
  }
  const oldAccount = delayedResponse()
  const oldRepositories = delayedResponse()
  const cancelledAccount = delayedResponse()
  const account = (id: string) => Response.json({ user: { id, username: id } })
  let loginNumber = 0
  const calls: Array<[string, string | null]> = []
  t.mock.method(globalThis, 'fetch', async (input: URL, options: RequestInit) => {
    const route = input.pathname
    const auth = new Headers(options.headers).get('authorization')
    calls.push([route, auth])
    if (route === '/auth/github/cli/start') {
      loginNumber++
      return Response.json({
        loginId: 'test',
        pollSecret: 'fixture',
        userCode: 'TEST',
        beginPath: '/auth/github/cli/begin?test',
      })
    }
    if (route === '/auth/github/cli/token') return Response.json({ token: `login-${loginNumber}` })
    if (route === '/auth/me') {
      if (auth === 'Bearer old') return oldAccount.promise
      if (auth === 'Bearer login-1') return cancelledAccount.promise
      if (auth === 'Bearer login-2') return account('new')
    }
    if (route === '/auth/logout') return new Response(null, { status: 204 })
    if (route === '/github/repositories') {
      if (auth === 'Bearer old') return oldRepositories.promise
      if (auth === 'Bearer login-2') return Response.json({ repositories: [] })
    }
    assert.fail(`Unexpected request ${route} (${auth})`)
  })

  const initial = api.getAuthStatus()
  const oldRead = assert.rejects(api.listRepositories(), /sign in/i)
  await tick()
  assert.equal((await api.signOut()).state, 'signed-out')
  oldAccount.resolve(account('old'))
  assert.equal((await initial).state, 'signed-out')

  await api.startGithubSignIn()
  await tick()
  assert.ok(calls.some(([route, auth]) => route === '/auth/me' && auth === 'Bearer login-1'))
  api.cancelSignIn()
  cancelledAccount.resolve(account('cancelled'))
  await tick()
  assert.equal((await api.getAuthStatus()).state, 'signed-out')

  await api.startGithubSignIn()
  await tick()
  const status = await api.getAuthStatus()
  assert.equal(status.state, 'signed-in')
  assert.equal(status.user.id, 'new')
  const newRead = api.listRepositories()
  await tick()
  assert.ok(
    calls.some(([route, auth]) => route === '/github/repositories' && auth === 'Bearer login-2'),
  )
  oldRepositories.resolve(Response.json([], { status: 401 }))
  assert.deepEqual(await newRead, [])
  await oldRead
  assert.equal((await api.getAuthStatus()).state, 'signed-in')
})
