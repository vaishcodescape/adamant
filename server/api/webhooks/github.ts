import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import * as crypto from 'crypto'
import {
  CORRELATION_ID_HEADER,
  deriveWebhookCorrelationId,
  extractCorrelationIdFromHeaders,
} from '../../shared/correlation.ts'
import {
  DuplicateDeliveryError,
  defaultWebhookService,
  type WebhookService,
} from '../services/webhookService.ts'

function verifySignature(signature: string | null, rawBody: string, secret: string): boolean {
  if (!signature || !signature.startsWith('sha256=')) return false

  try {
    const hmac = crypto.createHmac('sha256', secret)
    hmac.update(rawBody)
    const expectedSignature = `sha256=${hmac.digest('hex')}`
    const actual = Buffer.from(signature)
    const expected = Buffer.from(expectedSignature)
    if (actual.length !== expected.length) return false

    return crypto.timingSafeEqual(actual, expected)
  } catch {
    return false
  }
}

// GitHub caps webhook payloads at 25 MB. The body is buffered before the HMAC
// can be checked, so anything larger is refused unread.
const MAX_WEBHOOK_BYTES = 25 * 1024 * 1024
const SAFE_DELIVERY_ID = /^[A-Za-z0-9._:-]{1,128}$/
const SAFE_EVENT_NAME = /^[A-Za-z0-9_.-]{1,64}$/

/** `service` is injectable so tests can drive the handler without a database. */
export function createGithubWebhookRoute(service?: WebhookService) {
  const github = new Hono()

  github.use('/', bodyLimit({ maxSize: MAX_WEBHOOK_BYTES }))

  github.post('/', async (c) => {
    const secret = process.env.GITHUB_WEBHOOK_SECRET
    if (!secret) {
      console.warn('GITHUB_WEBHOOK_SECRET is not set.')
      return c.json({ error: 'Server configuration error' }, 500)
    }

    const signature = c.req.header('x-hub-signature-256') ?? null
    const event = c.req.header('x-github-event') ?? ''
    const deliveryId = c.req.header('x-github-delivery') ?? ''

    if (!deliveryId || !SAFE_DELIVERY_ID.test(deliveryId)) {
      return c.json({ error: 'Invalid or missing delivery ID' }, 400)
    }
    // GitHub always names the event. Without it the delivery would be stored
    // with an empty `event_type` and shown to `adamant watch` as `webhook:`.
    if (!event || !SAFE_EVENT_NAME.test(event)) {
      return c.json({ error: 'Invalid or missing event name' }, 400)
    }

    // We need the raw text to verify the HMAC signature
    const rawBody = await c.req.text()

    if (!verifySignature(signature, rawBody, secret)) {
      return c.json({ error: 'Invalid signature' }, 401)
    }

    let payload: unknown
    try {
      payload = JSON.parse(rawBody)
    } catch {
      return c.json({ error: 'Invalid JSON' }, 400)
    }
    if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
      return c.json({ error: 'Invalid JSON object payload' }, 400)
    }

    const headerCorrelationId = extractCorrelationIdFromHeaders(c.req.raw.headers)
    const correlationId = deriveWebhookCorrelationId(deliveryId, headerCorrelationId)
    try {
      await (service ?? defaultWebhookService()).processEvent(
        deliveryId,
        event,
        payload,
        rawBody,
        headerCorrelationId,
      )
      c.header(CORRELATION_ID_HEADER, correlationId)
      return c.json({ message: 'Accepted' }, 202)
    } catch (error: unknown) {
      // A replay is not an error for GitHub; ACK it and do not start a second run.
      if (error instanceof DuplicateDeliveryError) {
        return c.json({ message: 'Duplicate delivery ignored' }, 202)
      }
      console.error('Webhook processing error:', error)
      return c.json({ error: 'Internal server error' }, 500)
    }
  })

  return github
}
