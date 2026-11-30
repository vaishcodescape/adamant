import { randomUUID } from 'node:crypto'

export const CORRELATION_ID_HEADER = 'x-adamant-correlation-id'
export const CORRELATION_ID_PATTERN = /^[A-Za-z0-9._:-]{1,64}$/

const SECRET_PREFIX_PATTERN = /^(gh[pousr]_|github_pat_|sk-|bearer)/i

/**
 * Validates and normalizes a caller- or system-supplied correlation identifier.
 * Rejects empty, oversized, newline-injected, or secret-shaped values.
 */
export function normalizeCorrelationId(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!CORRELATION_ID_PATTERN.test(trimmed)) return null
  if (SECRET_PREFIX_PATTERN.test(trimmed)) return null
  return trimmed
}

/**
 * Generates a bounded ASCII correlation identifier for run tracing.
 */
export function generateCorrelationId(prefix = 'corr'): string {
  const safePrefix = normalizeCorrelationId(prefix) ?? 'corr'
  return `${safePrefix.slice(0, 20)}-${randomUUID().slice(0, 12)}`
}

/**
 * Extracts a validated correlation identifier from Fetch/Hono `Headers` or a
 * plain header dictionary without throwing on malformed header values.
 */
export function extractCorrelationIdFromHeaders(
  headers: Headers | Readonly<Record<string, string | undefined>> | null | undefined,
): string | null {
  if (!headers) return null
  if (typeof (headers as Headers).get === 'function') {
    const h = headers as Headers
    return (
      normalizeCorrelationId(h.get(CORRELATION_ID_HEADER)) ??
      normalizeCorrelationId(h.get('x-request-id')) ??
      null
    )
  }
  const record = headers as Readonly<Record<string, string | undefined>>
  for (const [key, val] of Object.entries(record)) {
    const lower = key.toLowerCase()
    if (lower === CORRELATION_ID_HEADER || lower === 'x-request-id') {
      const normalized = normalizeCorrelationId(val)
      if (normalized) return normalized
    }
  }
  return null
}

/**
 * Derives a deterministic bounded correlation identifier for GitHub webhooks
 * using an explicit tracing header first, falling back to `gh-<deliveryId>`.
 */
export function deriveWebhookCorrelationId(
  deliveryId?: string | null,
  explicitHeader?: string | null,
): string {
  const explicit = normalizeCorrelationId(explicitHeader)
  if (explicit) return explicit
  const normalizedDelivery = normalizeCorrelationId(deliveryId)
  if (normalizedDelivery) {
    return `gh-${normalizedDelivery}`.slice(0, 64)
  }
  return generateCorrelationId('wh')
}

/**
 * Attaches `correlationId` onto an audit or job payload only when present, keeping
 * legacy payloads without correlation metadata completely unchanged.
 */
export function withCorrelationPayload<T extends Readonly<Record<string, unknown>>>(
  correlationId: string | null | undefined,
  payload: T,
): T & { readonly correlationId?: string } {
  const normalized = normalizeCorrelationId(correlationId)
  if (!normalized) return payload
  if ('correlationId' in payload && normalizeCorrelationId(payload['correlationId']) !== null) {
    return payload
  }
  return { ...payload, correlationId: normalized }
}

/**
 * Attaches the correlation header onto outgoing HTTP/GitHub request headers when valid.
 */
export function attachCorrelationHeader(
  correlationId: string | null | undefined,
  headers: Readonly<Record<string, string>> = {},
): Record<string, string> {
  const normalized = normalizeCorrelationId(correlationId)
  if (!normalized) return { ...headers }
  return {
    ...headers,
    [CORRELATION_ID_HEADER]: normalized,
  }
}
