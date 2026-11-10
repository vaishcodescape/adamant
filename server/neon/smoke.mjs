import process from 'node:process'
import console from 'node:console'
import { setTimeout } from 'node:timers'
import { randomBytes, randomUUID } from 'node:crypto'
import { createRealtimeClient } from '@neon/realtime/client'
import OpenAI from 'openai'
import pg from 'pg'

// Live test: generates two disposable accounts when credentials are omitted.
// Set NEON_SMOKE_SIGNUP=1 to create accounts with explicitly supplied credentials.
const names = [
  'DATABASE_URL',
  'NEON_AUTH_BASE_URL',
  'NEON_REALTIME_URL',
  'NEON_AI_GATEWAY_BASE_URL',
  'NEON_AI_GATEWAY_TOKEN',
  'NEON_SMOKE_MODEL',
]
const missing = names.filter((name) => !process.env[name])
if (missing.length) {
  console.error(`Missing required environment variables: ${missing.join(', ')}`)
  process.exit(1)
}
const authUrl = process.env.NEON_AUTH_BASE_URL.replace(/\/+$/, '')
const apiUrl = (
  process.env.ADAMANT_API_URL ||
  process.env.NEON_FUNCTION_URL ||
  'http://127.0.0.1:8787/cloud'
).replace(/\/+$/, '')
const credentialNames = [
  'NEON_SMOKE_EMAIL_1',
  'NEON_SMOKE_PASSWORD_1',
  'NEON_SMOKE_EMAIL_2',
  'NEON_SMOKE_PASSWORD_2',
]
const suppliedCredentials = credentialNames.filter((name) => !!process.env[name])
if (suppliedCredentials.length > 0 && suppliedCredentials.length !== credentialNames.length) {
  console.error(
    'Supply all four NEON_SMOKE_EMAIL_1/2 and NEON_SMOKE_PASSWORD_1/2 variables, or none',
  )
  process.exit(1)
}
const generatedAccounts = suppliedCredentials.length === 0
const credentials = [1, 2].map((index) =>
  generatedAccounts
    ? {
        email: `adamant-smoke-${randomUUID()}@example.com`,
        password: `Aa1!${randomBytes(24).toString('base64url')}`,
      }
    : {
        email: process.env[`NEON_SMOKE_EMAIL_${index}`],
        password: process.env[`NEON_SMOKE_PASSWORD_${index}`],
      },
)
const signupRequested = generatedAccounts || process.env.NEON_SMOKE_SIGNUP === '1'
const origin = process.env.NEON_SMOKE_ORIGIN || 'http://localhost:5173'
let failures = 0
const check = (name, ok) => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`)
  if (!ok) failures++
}
function cookieJar() {
  const cookies = new Map()
  return {
    async request(path, body) {
      const headers = { origin, 'content-type': 'application/json' }
      if (cookies.size) headers.cookie = [...cookies].map(([k, v]) => `${k}=${v}`).join('; ')
      const response = await globalThis.fetch(`${authUrl}${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
      for (const cookie of response.headers.getSetCookie()) {
        const first = cookie.split(';', 1)[0]
        const at = first.indexOf('=')
        if (at >= 0) cookies.set(first.slice(0, at), first.slice(at + 1))
      }
      return {
        ok: response.ok,
        status: response.status,
        data: await response.json().catch(() => null),
      }
    },
  }
}
async function api(path, token, method = 'GET', body) {
  return globalThis.fetch(`${apiUrl}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}
async function run() {
  const accounts = []
  for (const index of [1, 2]) {
    const jar = cookieJar()
    const { email, password } = credentials[index - 1]
    if (signupRequested) {
      const signup = await jar.request('/sign-up/email', {
        email,
        password,
        name: `Adamant smoke ${index}`,
      })
      check(`account ${index} signup`, signup.ok)
      if (!signup.ok)
        throw new Error('Signup failed; check verification and trusted origin settings')
      const signout = await jar.request('/sign-out', {})
      check(`account ${index} signup signout`, signout.ok)
    }
    const login = await jar.request('/sign-in/email', { email, password })
    check(`account ${index} signin`, login.ok)
    if (!login.ok) {
      console.error(
        `Sign in returned HTTP ${login.status}; email verification or another auth policy may be required`,
      )
      throw new Error('Sign in failed')
    }
    const tokenResult = await jar.request('/token')
    const token = tokenResult.data?.token
    check(`account ${index} JWT`, tokenResult.ok && typeof token === 'string')
    if (typeof token !== 'string') throw new Error('Token issuance failed')
    accounts.push({ jar, token })
  }
  const unauth = await globalThis.fetch(`${apiUrl}/me`)
  check('cloud API rejects anonymous access', unauth.status === 401)
  const first = await api('/me', accounts[0].token)
  const second = await api('/me', accounts[1].token)
  const firstUser = (await first.json()).data
  const secondUser = (await second.json()).data
  check(
    'cloud API provisions isolated users',
    first.ok && second.ok && !!firstUser?.id && !!secondUser?.id && firstUser.id !== secondUser.id,
  )
  if (!firstUser?.id || !secondUser?.id) throw new Error('Profiles unavailable')
  const client = createRealtimeClient({ url: process.env.NEON_REALTIME_URL })
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 })
  let profileChanged = false
  try {
    const sealedResponse = await api('/profile/live', accounts[0].token, 'POST')
    check('authenticated realtime query', sealedResponse.ok)
    if (!sealedResponse.ok) throw new Error('Realtime query unavailable')
    const subscription = client.subscribe(await sealedResponse.json())
    let resolveInitial
    let resolveChange
    const initial = new Promise((resolve) => {
      resolveInitial = resolve
    })
    const changed = new Promise((resolve) => {
      resolveChange = resolve
    })
    const marker = `smoke-${Date.now()}`
    subscription.onChange((snapshot) => {
      if (snapshot.status === 'live' && snapshot.data) resolveInitial(snapshot.data)
      if (snapshot.data?.some((row) => row.display_name === marker)) resolveChange(snapshot.data)
    })
    const timeout = (promise) =>
      Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve(null), 15000))])
    const initialRows = await timeout(initial)
    check(
      'realtime initial owner rows',
      Array.isArray(initialRows) &&
        initialRows.length === 1 &&
        initialRows[0].user_id === firstUser.id,
    )
    const updated = await api('/profile', accounts[0].token, 'PUT', {
      displayName: marker,
      userId: secondUser.id,
    })
    check('profile write accepted', updated.ok)
    profileChanged = updated.ok
    const changedRows = await timeout(changed)
    check(
      'realtime reflects committed profile update',
      Array.isArray(changedRows) &&
        changedRows.length === 1 &&
        changedRows[0].user_id === firstUser.id,
    )
    const other = await api('/me', accounts[1].token)
    const otherProfile = (await other.json()).data
    check(
      'request-supplied owner cannot change another profile',
      other.ok && otherProfile?.displayName === secondUser.displayName,
    )
    const rows = await pool.query(
      'SELECT user_id FROM neon_profiles WHERE user_id = ANY($1::uuid[])',
      [[firstUser.id, secondUser.id]],
    )
    check('postgres persisted both profiles', rows.rowCount === 2)
    subscription.unsubscribe()
  } finally {
    if (profileChanged) {
      const restored = await api('/profile', accounts[0].token, 'PUT', {
        displayName: firstUser.displayName,
      }).catch(() => null)
      check('original profile restored', !!restored?.ok)
    }
    client.close()
    await pool.end()
  }
  const gateway = new OpenAI({
    apiKey: process.env.NEON_AI_GATEWAY_TOKEN,
    baseURL: `${process.env.NEON_AI_GATEWAY_BASE_URL.replace(/\/+$/, '')}/v1`,
    maxRetries: 0,
    timeout: 20_000,
  })
  try {
    const completion = await gateway.chat.completions.create({
      model: process.env.NEON_SMOKE_MODEL,
      messages: [{ role: 'user', content: 'Reply with OK.' }],
      max_tokens: 16,
    })
    check(
      'AI gateway completion',
      typeof completion.choices[0]?.message?.content === 'string' &&
        completion.choices[0].message.content.length > 0,
    )
  } catch (error) {
    const status = error && typeof error === 'object' && 'status' in error ? error.status : 'error'
    console.error(`FAIL AI gateway completion (HTTP ${status})`)
    failures++
  }
  for (const [index, account] of accounts.entries()) {
    const result = await account.jar.request('/sign-out', {})
    check(`account ${index + 1} signout`, result.ok)
    const session = await account.jar.request('/get-session')
    check(`account ${index + 1} session ended`, session.ok && !session.data?.session)
  }
}
try {
  await run()
} catch (error) {
  failures++
  // Do not expose server responses, credentials or connection strings.
  console.error(`FAIL smoke execution: ${error instanceof Error ? error.name : 'Error'}`)
}
if (!signupRequested) console.log('SKIP signup (using existing supplied accounts)')
if (generatedAccounts) console.log('Disposable test accounts are not deleted automatically')
process.exit(failures ? 1 : 0)
