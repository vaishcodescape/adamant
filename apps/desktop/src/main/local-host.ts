import path from 'node:path'
import { createLocalHost } from '../../../../server/orchestrator/host.ts'
import { redactText } from '../../../../server/agent/recorder.ts'

const directory = process.argv[2]
if (!directory || !process.parentPort) throw new Error('Desktop host must be launched by Electron')
const parent = process.parentPort
async function start() {
  const { localHostSettings } = await import('../../../../server/orchestrator/settings.ts')
  const host = await createLocalHost({
    ...(await localHostSettings(process.env, path.join(directory ?? '', 'orchestrator'))),
    onError: () => {
      parent.postMessage({ fatal: true })
      process.exit(1)
    },
  })
  let stopping = false
  parent.on('message', (event) => {
    const message = event.data as { id?: unknown; request?: unknown; stop?: unknown }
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
void start().catch(() => {
  parent.postMessage({ fatal: true })
  process.exit(1)
})
