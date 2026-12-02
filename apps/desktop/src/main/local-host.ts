import path from 'node:path'
import { createLocalHost } from '../../../../server/orchestrator/host.ts'
import { redactText } from '../../../../server/agent/recorder.ts'

const directory = process.argv[2]
if (!directory || !process.parentPort) throw new Error('Desktop host must be launched by Electron')
const parent = process.parentPort
/** The only variables the app may change in a running host: the credentials its runs use. */
const SETTABLE_ENV = new Set(['CURSOR_API_KEY', 'OPENROUTER_API_KEY'])

/**
 * `process.exit` drops a message still queued on the parent port. The client would then see only
 * the exit and restart a configuration that cannot succeed.
 */
function exitAfterFatal(error?: string): void {
  parent.postMessage({
    fatal: true,
    ...(error === undefined ? {} : { error }),
  })
  setImmediate(() => process.exit(1))
}

async function start() {
  const { localHostSettings } = await import('../../../../server/orchestrator/settings.ts')
  const host = await createLocalHost({
    ...(await localHostSettings(process.env, path.join(directory ?? '', 'orchestrator'))),
    onError: () => {
      // A dropped database connection or a failed schedule is recoverable: the next process
      // requeues tasks left running. fatal would stop the client restarting, and every later
      // prompt would fail until the app itself was restarted.
      setImmediate(() => process.exit(1))
    },
  })
  let stopping = false
  parent.on('message', (event) => {
    const message = event.data as {
      id?: unknown
      request?: unknown
      stop?: unknown
      env?: unknown
    }
    if (typeof message.env === 'object' && message.env !== null) {
      for (const [name, value] of Object.entries(message.env)) {
        if (!SETTABLE_ENV.has(name)) continue
        // The harnesses read process.env when each run starts.
        if (typeof value === 'string' && value.length > 0) process.env[name] = value
        else delete process.env[name]
      }
      return
    }
    if (message.stop === true) {
      if (stopping) return
      stopping = true
      void host.stop().finally(() => process.exit(0))
      return
    }
    if (stopping || typeof message.id !== 'string') return
    const id = message.id
    void host.request(message.request).then(
      (result) => parent.postMessage({ id, result }),
      (error: unknown) =>
        parent.postMessage({
          id,
          error: redactText(
            error instanceof Error ? error.message : 'Local host request failed',
          ).slice(0, 1000),
        }),
    )
  })
  parent.postMessage({ ready: true })
}
void start().catch((error: unknown) => {
  exitAfterFatal(
    redactText(error instanceof Error ? error.message : 'Local host startup failed').slice(0, 500),
  )
})
