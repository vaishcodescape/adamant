import { createRemoteJWKSet, jwtVerify } from 'jose'

export function createNeonTokenVerifier(authBaseUrl: string, jwksUrl: string) {
  const issuer = new URL(authBaseUrl).origin
  const jwks = createRemoteJWKSet(new URL(jwksUrl))
  return async (authorization: string | undefined): Promise<string | null> => {
    const match = /^Bearer ([^\s]+)$/i.exec(authorization ?? '')
    if (!match?.[1]) return null
    try {
      const { payload } = await jwtVerify(match[1], jwks, {
        issuer,
        algorithms: ['EdDSA'],
        requiredClaims: ['sub', 'exp', 'iat'],
      })
      return typeof payload.sub === 'string' && payload.sub.length > 0 ? payload.sub : null
    } catch {
      return null
    }
  }
}
