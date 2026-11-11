import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { generateKeyPair, exportJWK, SignJWT } from 'jose'
import { after, before, describe, it } from 'node:test'
import { neonGatewayOptions } from '../../server/neon/gateway.ts'
import { createNeonTokenVerifier } from '../../server/neon/auth.ts'

describe('Neon auth and gateway configuration', () => {
  let authBaseUrl = ''
  let jwksUrl = ''
  let verifier: ReturnType<typeof createNeonTokenVerifier>
  let validToken = ''
  let expiredToken = ''
  let wrongIssuerToken = ''
  let closeServer: () => Promise<void> = async () => {}

  before(async () => {
    const { privateKey, publicKey } = await generateKeyPair('EdDSA')
    const jwk = await exportJWK(publicKey)
    jwk.kid = 'local-test-key'
    jwk.alg = 'EdDSA'
    jwk.use = 'sig'
    const server = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ keys: [jwk] }))
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string')
      throw new Error('Could not bind local JWKS test server')
    authBaseUrl = `http://127.0.0.1:${address.port}/`
    jwksUrl = new URL('/.well-known/jwks.json', authBaseUrl).href
    closeServer = () =>
      new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
    verifier = createNeonTokenVerifier(authBaseUrl, jwksUrl)
    const now = Math.floor(Date.now() / 1000)
    const sign = (issuer: string, exp: number) =>
      new SignJWT({})
        .setProtectedHeader({ alg: 'EdDSA', kid: 'local-test-key' })
        .setIssuer(issuer)
        .setSubject('neon-user-1')
        .setIssuedAt(now)
        .setExpirationTime(exp)
        .sign(privateKey)
    validToken = await sign(new URL(authBaseUrl).origin, now + 300)
    expiredToken = await sign(new URL(authBaseUrl).origin, now - 30)
    wrongIssuerToken = await sign('https://wrong-issuer.invalid', now + 300)
  })
  after(async () => closeServer())

  it('accepts a valid JWT and rejects missing, malformed, expired, and wrong-issuer tokens', async () => {
    assert.equal(await verifier(`Bearer ${validToken}`), 'neon-user-1')
    assert.equal(await verifier(undefined), null)
    assert.equal(await verifier('Bearer not-a-jwt'), null)
    assert.equal(await verifier(`Bearer ${expiredToken}`), null)
    assert.equal(await verifier(`Bearer ${wrongIssuerToken}`), null)
  })

  it('enables the gateway only with complete HTTPS settings', () => {
    assert.equal(neonGatewayOptions({}), undefined)
    assert.throws(
      () => neonGatewayOptions({ NEON_AI_GATEWAY_BASE_URL: 'https://gateway.example' }),
      /both required/,
    )
    assert.throws(() => neonGatewayOptions({ NEON_AI_GATEWAY_TOKEN: 'secret' }), /both required/)
    assert.throws(
      () =>
        neonGatewayOptions({
          NEON_AI_GATEWAY_BASE_URL: 'http://gateway.example',
          NEON_AI_GATEWAY_TOKEN: 'secret',
        }),
      /HTTPS/,
    )
    assert.deepEqual(
      neonGatewayOptions({
        NEON_AI_GATEWAY_BASE_URL: 'https://gateway.example/',
        NEON_AI_GATEWAY_TOKEN: 'secret',
      }),
      {
        apiKey: 'secret',
        configuration: { baseURL: 'https://gateway.example/v1' },
      },
    )
  })
})
