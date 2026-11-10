import { type Readable, type Writable } from 'node:stream'
import { z } from 'zod'
import { redactText } from '../agent/recorder.ts'
import { HostRequest } from './contract.ts'
import { type LocalHost } from './host.ts'

const Envelope = z.object({
  id: z.string().min(1).max(128),
  request: z.union([HostRequest, z.object({ method: z.literal('shutdown') })]),
})
const MAX_REQUEST_BYTES = 1024 * 1024
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024
const MAX_IN_FLIGHT = 16

/** Newline-delimited JSON, with bounded framing and backpressure. No network listener is opened. */
export async function serveLocalStdio(
  host: Pick<LocalHost, 'request' | 'stop'>,
  input: Readable,
  output: Writable,
): Promise<void> {
  const pending = new Map<string, Promise<void>>()
  let stopped: Promise<void> | undefined
  const stopHost = () => {
    stopped ??= Promise.resolve().then(() => host.stop())
    return stopped
  }
  let shutdown = false
  let buffered = Buffer.alloc(0)
  let discarding = false
  // One writer prevents large responses interleaving on a slow pipe.
  let writing: Promise<void> = Promise.resolve()
  const send = (response: unknown) => {
    const line = `${JSON.stringify(response)}\n`
    const result = writing.then(
      () =>
        new Promise<void>((resolve, reject) => {
          output.write(line, (error) => (error ? reject(error) : resolve()))
        }),
    )
    writing = result
    return result
  }
  const errorResponse = (id: string | null, error: unknown) => ({
    id,
    error: redactText(error instanceof Error ? error.message : 'Local host request failed').slice(
      0,
      2000,
    ),
  })
  const dispatch = async (line: Buffer) => {
    let parsed: unknown
    try {
      parsed = JSON.parse(line.toString('utf8'))
    } catch {
      await send(errorResponse(null, new Error('Invalid JSON request')))
      return
    }
    const result = Envelope.safeParse(parsed)
    if (!result.success) {
      await send(
        errorResponse(
          z.object({ id: z.string().min(1).max(128) }).safeParse(parsed).data?.id ?? null,
          new Error('Invalid request envelope or parameters'),
        ),
      )
      return
    }
    const { id, request } = result.data
    if (pending.has(id)) {
      await send(errorResponse(id, new Error('Duplicate in-flight request id')))
      return
    }
    if (request.method === 'shutdown') {
      shutdown = true
      await stopHost()
      await Promise.all(pending.values())
      await send({ id, result: { stopped: true } })
      return
    }
    const work = (async () => {
      try {
        const response = { id, result: await host.request(request) }
        if (Buffer.byteLength(JSON.stringify(response)) > MAX_RESPONSE_BYTES)
          throw new Error(
            'Response exceeds transport limit; request snapshot with includeOutputs:false and page results with task',
          )
        await send(response)
      } catch (error) {
        await send(errorResponse(id, error))
      }
    })()
    pending.set(id, work)
    // Errors on output are fatal; observe here as well so a disconnected reader cannot cause an unhandled rejection.
    void work.finally(() => pending.delete(id)).catch(() => {})
    if (pending.size >= MAX_IN_FLIGHT) await Promise.race(pending.values())
  }

  // A broken ready response can destroy input before its async iterator is installed.
  // Observe errors for the entire transport lifetime; the iterator/write promise propagates them.
  const inputFailed = () => {}
  const outputFailed = (error: Error) => {
    input.destroy(error)
  }
  const outputClosed = () => {
    if (!output.writableFinished) input.destroy()
  }
  input.on('error', inputFailed)
  output.on('error', outputFailed)
  output.on('close', outputClosed)
  try {
    await send({ type: 'ready', protocolVersion: 1 })
    for await (const chunk of input) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
      let offset = 0
      while (offset < bytes.length && !shutdown) {
        const end = bytes.indexOf(10, offset)
        const segment = bytes.subarray(offset, end < 0 ? bytes.length : end)
        if (!discarding && buffered.length + segment.length > MAX_REQUEST_BYTES) {
          discarding = true
          buffered = Buffer.alloc(0)
          await send(errorResponse(null, new Error('Request exceeds one MiB limit')))
        }
        if (!discarding) buffered = Buffer.concat([buffered, segment])
        if (end < 0) break
        if (!discarding && buffered.length) await dispatch(buffered)
        buffered = Buffer.alloc(0)
        discarding = false
        offset = end + 1
      }
      if (shutdown) break
    }
    if (!shutdown && buffered.length && !discarding) await dispatch(buffered)
    await Promise.all(pending.values())
    await writing
  } finally {
    // Requests may still be resolving when a pipe disconnects. Stop them before returning.
    await stopHost()
    await Promise.allSettled(pending.values())
    output.removeListener('error', outputFailed)
    output.removeListener('close', outputClosed)
    input.removeListener('error', inputFailed)
  }
}
