import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import { redactDatabaseError } from '../services/databaseErrors.ts'
import { type AuthVariables } from '../middleware/auth.ts'
import {
  createActivityService,
  type ActivityEvent,
  type ActivityService,
} from '../services/activityService.ts'
import { type ActivityVisibility } from '../services/repositoryAccess.ts'

// Proxies and load balancers close a quiet stream after about a minute, and
// every reconnect replays history. A comment frame keeps the stream open.
const DEFAULT_HEARTBEAT_MS = 20_000

// Ids already sent are kept so a live event that was also in the history
// replay goes out once. That overlap is at most a replay's worth of events;
// remembering every id for the life of an `adamant watch` grew without bound.
const DEFAULT_DEDUPE_WINDOW = 2_000

export type ActivityRouteOptions = {
  heartbeatMs?: number
  /** How many recently sent event ids a connection remembers. */
  dedupeWindow?: number
  /** Which events this user may receive. Absent only without a database, on a local stand-in. */
  visibility?: ActivityVisibility
}

/**
 * Creates the /activity router for Server-Sent Events.
 * Serializes history replay and live pub/sub delivery through a single output queue
 * so clients receive chronological, deduplicated activity with graceful abort cleanup.
 */
export function createActivityRoute(service?: ActivityService, options: ActivityRouteOptions = {}) {
  const activity = new Hono<{ Variables: AuthVariables }>()
  const activityService = service ?? createActivityService()
  const heartbeatMs = options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS
  const dedupeWindow = options.dedupeWindow ?? DEFAULT_DEDUPE_WINDOW

  activity.get('/', async (c) => {
    const lastEventId = c.req.header('last-event-id') ?? c.req.query('lastEventId') ?? null
    const userId = c.get('userId')

    /** Never throws. If visibility cannot be worked out, nothing is shown. */
    const visibleOf = async (events: readonly ActivityEvent[]): Promise<ActivityEvent[]> => {
      if (!options.visibility) return [...events]
      if (!userId) return []
      try {
        return await options.visibility(userId, events)
      } catch (error) {
        console.error('could not work out activity visibility', redactDatabaseError(error))
        return []
      }
    }

    c.header('Content-Type', 'text/event-stream')
    c.header('Cache-Control', 'no-cache')
    c.header('Connection', 'keep-alive')

    return streamSSE(c, async (stream) => {
      let active = true
      let cleanedUp = false
      let unsubscribe = () => {}
      let resolveStreamPromise: (() => void) | null = null
      let heartbeat: ReturnType<typeof setInterval> | undefined

      const cleanup = () => {
        if (cleanedUp) return
        cleanedUp = true
        active = false
        clearInterval(heartbeat)
        unsubscribe()
        if (resolveStreamPromise) {
          resolveStreamPromise()
          resolveStreamPromise = null
        }
      }

      // Insertion-ordered, so the oldest id is the first one iterated.
      const sentEventIds = new Set<string>()
      const liveQueue: ActivityEvent[] = []
      let historyLoaded = false
      let isFlushing = false

      const remember = (id: string) => {
        sentEventIds.add(id)
        if (sentEventIds.size > dedupeWindow) {
          const oldest = sentEventIds.values().next().value
          if (oldest !== undefined) sentEventIds.delete(oldest)
        }
      }

      const safeWrite = async (event: ActivityEvent): Promise<boolean> => {
        if (!active) return false
        if (sentEventIds.has(event.id)) return true
        try {
          await stream.writeSSE({
            id: event.id,
            event: event.type,
            data: JSON.stringify(event.payload),
          })
          remember(event.id)
          return true
        } catch {
          cleanup()
          return false
        }
      }

      const flushQueue = async () => {
        if (isFlushing || !historyLoaded || !active) return
        isFlushing = true
        while (liveQueue.length > 0 && active) {
          const nextEvt = liveQueue.shift()
          if (nextEvt && (await visibleOf([nextEvt])).length > 0) {
            const ok = await safeWrite(nextEvt)
            if (!ok) break
          }
        }
        isFlushing = false
      }

      const listener = (event: ActivityEvent) => {
        if (!active) return
        liveQueue.push(event)
        if (historyLoaded) {
          void flushQueue()
        }
      }

      unsubscribe = activityService.subscribe(listener)

      stream.onAbort(() => {
        cleanup()
      })

      if (c.req.raw.signal.aborted) {
        cleanup()
        return
      }

      try {
        const history = await activityService.getHistory()
        let startIndex = 0
        if (lastEventId) {
          const foundIdx = history.findIndex((e) => e.id === lastEventId)
          if (foundIdx !== -1) {
            startIndex = foundIdx + 1
          }
        }

        for (const evt of await visibleOf(history.slice(startIndex))) {
          if (!active) break
          const ok = await safeWrite(evt)
          if (!ok) break
        }
      } finally {
        historyLoaded = true
      }

      if (active) {
        await flushQueue()
        heartbeat = setInterval(() => {
          stream.write(': ping\n\n').catch(() => cleanup())
        }, heartbeatMs)
        heartbeat.unref()
      }

      await new Promise<void>((resolve) => {
        resolveStreamPromise = resolve
        const onAbort = () => {
          cleanup()
        }

        if (c.req.raw.signal.aborted || !active) {
          onAbort()
        } else {
          c.req.raw.signal.addEventListener('abort', onAbort, { once: true })
          stream.onAbort(() => {
            onAbort()
          })
        }
      })
    })
  })

  return activity
}
