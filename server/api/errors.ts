import { randomUUID } from 'node:crypto'
import { PUBLIC_ERROR_MESSAGES, PublicError, codeForStatus } from '@adamant/contract'
import { type Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { redactText } from '../agent/recorder.ts'

/**
 * Every error the API answers with has one shape, `{ error, code }`, and says nothing about how
 * the server is built. A failure nobody anticipated is logged in full with a short reference and
 * answered with that reference alone, so a report can be matched to the log without the reply
 * carrying a stack, a query or an address.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- any Hono app, whatever its env
export function installErrorHandlers(app: Hono<any>): void {
  app.notFound((c) => c.json({ error: 'Not found', code: 'not_found' }, 404))
  app.onError((error, c) => {
    if (error instanceof PublicError) {
      const status = error.status ?? 400
      return c.json({ error: error.message, code: error.code }, status as 400)
    }
    // Thrown by Hono itself (a body over its limit, a malformed request): its status is honest,
    // its text is a fixed phrase for the status.
    if (error instanceof HTTPException && error.status < 500) {
      const code = codeForStatus(error.status)
      return c.json({ error: PUBLIC_ERROR_MESSAGES[code], code }, error.status)
    }
    const reference = randomUUID().slice(0, 8)
    console.error(
      `[api] ${reference} ${c.req.method} ${c.req.path} failed:`,
      redactText(error instanceof Error ? (error.stack ?? error.message) : String(error)),
    )
    return c.json({ error: PUBLIC_ERROR_MESSAGES.internal, code: 'internal', reference }, 500)
  })
}
