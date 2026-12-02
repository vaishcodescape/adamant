import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createWebCorsMiddleware, webCorsOrigins } from '../../server/api/cors.ts'
import { Hono } from 'hono'

describe('web CORS', () => {
  it('allows the Adamant web origin by default', () => {
    assert.equal(webCorsOrigins().has('https://adamant-alpha.vercel.app'), true)
  })

  it('adds origins from ADAMANT_WEB_ORIGINS', () => {
    const origins = webCorsOrigins({
      ADAMANT_WEB_ORIGINS: 'https://example.test, https://other.test',
    })
    assert.equal(origins.has('https://example.test'), true)
    assert.equal(origins.has('https://other.test'), true)
  })

  it('answers OPTIONS and sets headers for an allowlisted Origin', async () => {
    const app = new Hono()
    app.use('*', createWebCorsMiddleware(new Set(['https://adamant-alpha.vercel.app'])))
    app.get('/health', (c) => c.json({ ok: true }))

    const preflight = await app.request('http://localhost/health', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://adamant-alpha.vercel.app',
        'Access-Control-Request-Method': 'GET',
      },
    })
    assert.equal(preflight.status, 204)
    assert.equal(
      preflight.headers.get('Access-Control-Allow-Origin'),
      'https://adamant-alpha.vercel.app',
    )

    const get = await app.request('http://localhost/health', {
      headers: { Origin: 'https://adamant-alpha.vercel.app' },
    })
    assert.equal(get.status, 200)
    assert.equal(get.headers.get('Access-Control-Allow-Origin'), 'https://adamant-alpha.vercel.app')
  })

  it('does not set CORS headers for an unknown Origin', async () => {
    const app = new Hono()
    app.use('*', createWebCorsMiddleware(new Set(['https://adamant-alpha.vercel.app'])))
    app.get('/health', (c) => c.json({ ok: true }))

    const get = await app.request('http://localhost/health', {
      headers: { Origin: 'https://evil.example' },
    })
    assert.equal(get.status, 200)
    assert.equal(get.headers.get('Access-Control-Allow-Origin'), null)
  })
})
