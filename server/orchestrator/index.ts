import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { redactText } from '../agent/recorder.ts'
import { createLocalHost } from './host.ts'
import { serveLocalStdio } from './stdio.ts'
import { localHostSettings } from './settings.ts'
export { localHostSettings } from './settings.ts'

async function main() {
  // Keep a wire-compatible stdout; failures and diagnostics belong on stderr.
  const host = await createLocalHost({
    ...(await localHostSettings()),
    onError: (error) => {
      process.stderr.write(
        `Local repository host failed: ${redactText(error instanceof Error ? error.message : 'unknown error').slice(0, 1000)}\n`,
      )
      process.exit(1)
    },
  })
  let stopping = false
  const stop = () => {
    if (stopping) return
    stopping = true
    const deadline = setTimeout(() => process.exit(1), 5000)
    void host.stop().then(
      () => {
        clearTimeout(deadline)
        process.exit(0)
      },
      () => process.exit(1),
    )
  }
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
  try {
    await serveLocalStdio(host, process.stdin, process.stdout)
  } finally {
    process.removeListener('SIGTERM', stop)
    process.removeListener('SIGINT', stop)
  }
}

const entry = process.argv[1]
if (entry && import.meta.url === pathToFileURL(path.resolve(entry)).href) {
  main().catch((error: unknown) => {
    process.stderr.write(
      `Cannot start or serve the local repository host: ${redactText(error instanceof Error ? error.message : 'unknown error').slice(0, 1000)}\n`,
    )
    process.exitCode = 1
  })
}
