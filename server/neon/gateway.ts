export type NeonGatewayOptions = { apiKey: string; configuration: { baseURL: string } }

/** Opt in only when both gateway credentials are configured. */
export function neonGatewayOptions(
  env: NodeJS.ProcessEnv = process.env,
): NeonGatewayOptions | undefined {
  const base = env.NEON_AI_GATEWAY_BASE_URL
  const token = env.NEON_AI_GATEWAY_TOKEN
  if (!base && !token) return undefined
  if (!base || !token)
    throw new Error('NEON_AI_GATEWAY_BASE_URL and NEON_AI_GATEWAY_TOKEN are both required')
  const url = new URL(base)
  if (url.protocol !== 'https:') throw new Error('NEON_AI_GATEWAY_BASE_URL must use HTTPS')
  return { apiKey: token, configuration: { baseURL: `${base.replace(/\/+$/, '')}/v1` } }
}
