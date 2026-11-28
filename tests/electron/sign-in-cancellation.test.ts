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
