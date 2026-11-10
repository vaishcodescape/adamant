import assert from 'node:assert/strict'
import { PassThrough, Writable } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import { describe, it } from 'node:test'
import { serveLocalStdio } from '../../server/orchestrator/stdio.ts'

type HostStub = {
  request(request: unknown): Promise<unknown>
  stop(): Promise<void>
}

function hostStub(
  request: HostStub['request'] = async (request) => request,
): HostStub & { requests: unknown[]; stopCount: number } {
  const state = { requests: [] as unknown[], stopCount: 0 }
  return {
    requests: state.requests,
    get stopCount() {
      return state.stopCount
    },
    async request(value) {
      state.requests.push(value)
      return request(value)
    },
    async stop() {
      state.stopCount++
    },
  }
}

function outputLines(output: PassThrough) {
  const lines: unknown[] = []
  let buffered = ''
  output.setEncoding('utf8')
  output.on('data', (chunk: string) => {
    buffered += chunk
    let newline = buffered.indexOf('\n')
    while (newline >= 0) {
      const line = buffered.slice(0, newline)
      buffered = buffered.slice(newline + 1)
      if (line) lines.push(JSON.parse(line) as unknown)
      newline = buffered.indexOf('\n')
    }
  })
  return lines
}

const waitFor = async (predicate: () => boolean, timeout = 3000) => {
  const end = Date.now() + timeout
  while (!predicate()) {
    if (Date.now() >= end) throw new Error('Timed out waiting for stdio protocol')
    await delay(5)
  }
}

const requestLine = (id: string, method = 'status') =>
  `${JSON.stringify({ id, request: { method } })}\n`

describe('local stdio protocol', () => {
  it('frames fragmented lines, reports malformed and oversized input, then accepts the next request', async () => {
    const input = new PassThrough()
    const output = new PassThrough()
    const lines = outputLines(output)
    const host = hostStub()
    const serving = serveLocalStdio(host, input, output)
    input.write('{"id":"frag')
    await delay(5)
    assert.equal(host.requests.length, 0)
    input.write('mented","request":{"method":"status"}}\nnot-json\n')
    input.write(
      `${JSON.stringify({ id: 'bad-parameters', request: { method: 'configure', repositoryId: 'bad', settings: {} } })}\n`,
    )
    input.write(`${'x'.repeat(1024 * 1024 + 1)}\n${requestLine('after-oversize')}`)
    input.end()
    await serving

    assert.deepEqual(host.requests, [{ method: 'status' }, { method: 'status' }])
    assert.deepEqual(lines[0], { type: 'ready', protocolVersion: 1 })
    assert.equal(lines.length, 6)
    assert.ok(lines.some((line) => JSON.stringify(line).includes('fragmented')))
    assert.ok(lines.some((line) => JSON.stringify(line).includes('after-oversize')))
    assert.equal(
      lines.filter((line) => JSON.stringify(line).includes('Invalid JSON request')).length,
      1,
    )
    assert.equal(
      lines.filter((line) => JSON.stringify(line).includes('Request exceeds one MiB limit')).length,
      1,
    )
    assert.ok(
      lines.some(
        (line) =>
          typeof line === 'object' &&
          line !== null &&
          'id' in line &&
          line.id === 'bad-parameters' &&
          'error' in line,
      ),
    )
    assert.equal(host.stopCount, 1)
  })

  it('keeps no more than sixteen host requests in flight', async () => {
    const input = new PassThrough()
    const output = new PassThrough()
    const lines = outputLines(output)
    const resolvers: (() => void)[] = []
    let active = 0
    let peak = 0
    const host = hostStub(async () => {
      active++
      peak = Math.max(peak, active)
      await new Promise<void>((resolve) => resolvers.push(resolve))
      active--
      return { done: true }
    })
    const serving = serveLocalStdio(host, input, output)
    input.write(Array.from({ length: 17 }, (_, index) => requestLine(`r${index}`)).join(''))
    await waitFor(() => resolvers.length === 16)
    assert.equal(peak, 16)
    resolvers[0]?.()
    await waitFor(() => resolvers.length === 17)
    for (const resolve of resolvers) resolve()
    input.end()
    await serving
    assert.equal(peak, 16)
    assert.equal(
      lines.filter((line) => typeof line === 'object' && line !== null && 'result' in line).length,
      17,
    )
    assert.equal(host.stopCount, 1)
  })

  it('stops once for shutdown and ignores later requests in the same input chunk', async () => {
    const input = new PassThrough()
    const output = new PassThrough()
    const lines = outputLines(output)
    const host = hostStub()
    const serving = serveLocalStdio(host, input, output)
    input.write(
      `${JSON.stringify({ id: 'bye', request: { method: 'shutdown' } })}\n${requestLine('late')}`,
    )
    input.end()
    await serving
    assert.deepEqual(host.requests, [])
    assert.deepEqual(lines, [
      { type: 'ready', protocolVersion: 1 },
      { id: 'bye', result: { stopped: true } },
    ])
    assert.equal(host.stopCount, 1)
  })

  it('stops the host at EOF even when there are no requests', async () => {
    const input = new PassThrough()
    const output = new PassThrough()
    const host = hostStub()
    const serving = serveLocalStdio(host, input, output)
    input.end()
    await serving
    assert.equal(host.stopCount, 1)
  })

  it('destroys the input when the output closes prematurely', async () => {
    const input = new PassThrough()
    const output = new PassThrough()
    output.resume()
    const host = hostStub()
    const serving = serveLocalStdio(host, input, output)
    await delay(5)
    output.destroy()
    await assert.rejects(serving, /Premature close/i)
    assert.equal(input.destroyed, true)
    assert.deepEqual(host.requests, [])
    assert.equal(host.stopCount, 1)
  })

  it('serializes writes under output backpressure', async () => {
    const input = new PassThrough()
    const chunks: string[] = []
    let writes = 0
    let activeWrites = 0
    let maxActiveWrites = 0
    const output = new Writable({
      highWaterMark: 1,
      write(chunk, _encoding, callback) {
        writes++
        activeWrites++
        maxActiveWrites = Math.max(maxActiveWrites, activeWrites)
        chunks.push(chunk.toString())
        setTimeout(() => {
          activeWrites--
          callback()
        }, 5)
      },
    })
    const host = hostStub(async (request) => ({ payload: JSON.stringify(request).repeat(1000) }))
    const serving = serveLocalStdio(host, input, output)
    input.write(`${requestLine('one')}${requestLine('two')}${requestLine('three')}`)
    input.end()
    await serving
    const outputText = chunks.join('')
    assert.equal(outputText.split('\n').filter(Boolean).length, 4)
    assert.equal(writes, 4)
    assert.equal(maxActiveWrites, 1)
    assert.equal(host.stopCount, 1)
  })

  it('rejects when the ready response cannot be written and stops once', async () => {
    const input = new PassThrough()
    const output = new Writable({
      write(_chunk, _encoding, callback) {
        callback(new Error('ready output failed'))
      },
    })
    output.on('error', () => {})
    const host = hostStub()
    const serving = serveLocalStdio(host, input, output)
    input.destroy(new Error('input closed during ready write'))
    await assert.rejects(serving, /ready output failed/)
    assert.equal(host.stopCount, 1)
  })

  it('rejects a later response write failure and stops once', async () => {
    const input = new PassThrough()
    let writes = 0
    const output = new Writable({
      write(_chunk, _encoding, callback) {
        writes++
        callback(writes === 1 ? undefined : new Error('response output failed'))
      },
    })
    output.on('error', () => {})
    const host = hostStub()
    const serving = serveLocalStdio(host, input, output)
    input.write(requestLine('fails'))
    input.end()
    await assert.rejects(serving, /response output failed/)
    assert.equal(host.requests.length, 1)
    assert.equal(host.stopCount, 1)
  })

  it('directs an oversized response to snapshot metadata and task result paging', async () => {
    const input = new PassThrough()
    const output = new PassThrough()
    const lines = outputLines(output)
    const host = hostStub(async () => ({ output: '😀'.repeat(3 * 1024 * 1024) }))
    const serving = serveLocalStdio(host, input, output)
    input.write(requestLine('huge'))
    input.end()
    await serving
    assert.ok(
      lines.some(
        (line) =>
          typeof line === 'object' &&
          line !== null &&
          'id' in line &&
          line.id === 'huge' &&
          'error' in line &&
          String(line.error).includes('includeOutputs:false') &&
          String(line.error).includes('task'),
      ),
    )
    assert.equal(host.stopCount, 1)
  })
})
