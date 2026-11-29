import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { describe, it } from 'node:test'
import { type Db } from '../../server/db/client.ts'
import { startHeartbeat } from '../../server/worker/heartbeat.ts'
import { FencedWorkerError, type WorkerLeaseContext } from '../../server/worker/runs.ts'
import { checkOpenRouterKey, openRouterModels } from '../../server/shared/openrouter.ts'
import { launchPlan, runInBackground, shimTarget } from '../../server/shared/process.ts'

const LEASE: WorkerLeaseContext = {
  runId: 'run-hb',
  workerId: 'worker-hb',
  leaseToken: 'tok-hb',
  leaseGeneration: 1,
  leasedUntil: new Date(Date.now() + 60_000),
}

function mockHeartbeatDb(behavior: () => Promise<{ rowCount: number }>): Db {
  const tx = {
    update: () => ({
      set: () => ({
        where: () => ({
          returning: async () => {
            const res = await behavior()
            return res.rowCount > 0 ? [{ id: LEASE.runId }] : []
          },
        }),
      }),
    }),
  }
  return {
    ...tx,
    transaction: async <T>(fn: (dbTx: typeof tx) => Promise<T>): Promise<T> => fn(tx),
  } as unknown as Db
}

describe('worker heartbeat white-box recovery', () => {
  it('renews lease cleanly and stops without aborting', async () => {
    const ac = new AbortController()
    const handle = startHeartbeat(
      mockHeartbeatDb(async () => ({ rowCount: 1 })),
      LEASE,
      ac,
      { intervalMs: 60_000 },
    )
    assert.equal(await handle.renewOnce(), true)
    assert.equal(ac.signal.aborted, false)
    await handle.stop()
  })

  it('fences and aborts immediately when lease is stolen (0 rows updated)', async () => {
    const ac = new AbortController()
    const fencedErrors: Error[] = []
    const handle = startHeartbeat(
      mockHeartbeatDb(async () => ({ rowCount: 0 })),
      LEASE,
      ac,
      {
        intervalMs: 60_000,
        onFenced: (err) => fencedErrors.push(err),
      },
    )
    assert.equal(await handle.renewOnce(), false)
    assert.equal(ac.signal.aborted, true)
    assert.ok(ac.signal.reason instanceof FencedWorkerError)
    assert.equal(fencedErrors.length, 1)
    await handle.stop()
  })

  it('retries transient errors with bounded backoff and fences after maxFailureWindowMs', async () => {
    let clock = 1000
    let attempts = 0
    const sleeps: number[] = []
    const ac = new AbortController()
    const handle = startHeartbeat(
      mockHeartbeatDb(async () => {
        attempts += 1
        if (attempts < 3) throw new Error('transient pg glitch')
        return { rowCount: 1 }
      }),
      LEASE,
      ac,
      {
        intervalMs: 60_000,
        maxFailureWindowMs: 90_000,
        retryDelaysMs: [100, 200],
        now: () => new Date(clock),
        sleep: async (ms) => {
          sleeps.push(ms)
          clock += ms
        },
      },
    )
    assert.equal(await handle.renewOnce(), true)
    assert.deepEqual(sleeps, [100, 200])
    await handle.stop()

    // Now exceed maxFailureWindowMs
    clock = 0
    const ac2 = new AbortController()
    const fenced: Error[] = []
    const handle2 = startHeartbeat(
      mockHeartbeatDb(async () => {
        clock += 50_000
        throw new Error('persistent outage')
      }),
      LEASE,
      ac2,
      {
        intervalMs: 60_000,
        maxFailureWindowMs: 90_000,
        retryDelaysMs: [100],
        now: () => new Date(clock),
        sleep: async () => {},
        onFenced: (e) => fenced.push(e),
      },
    )
    assert.equal(await handle2.renewOnce(), false)
    assert.equal(ac2.signal.aborted, true)
    assert.match(fenced[0]?.message ?? '', /exceeded 90000ms window/)
    await handle2.stop()
  })
})

describe('server/shared process and openrouter helpers', () => {
  it('parses Windows npm shims and builds cross-platform launch plans', () => {
    const cmdText = '@ECHO off\r\n"%_prog%" "%dp0%\\node_modules\\pkg\\bin\\cli.js" %*\r\n'
    assert.equal(
      shimTarget('C:\\tools\\codex.cmd', cmdText),
      'C:\\tools\\node_modules\\pkg\\bin\\cli.js',
    )
    assert.equal(shimTarget('C:\\tools\\codex.cmd', '@ECHO off\r\necho nope\r\n'), null)

    assert.deepEqual(launchPlan('/usr/bin/codex', ['exec'], 'linux'), {
      command: '/usr/bin/codex',
      args: ['exec'],
      env: {},
    })

    const winNodeBeside = launchPlan(
      'C:\\tools\\codex.cmd',
      ['exec'],
      'win32',
      () => cmdText,
      (p) => p === 'C:\\tools\\node.exe',
    )
    assert.equal(winNodeBeside.command, 'C:\\tools\\node.exe')
    assert.deepEqual(winNodeBeside.args, ['C:\\tools\\node_modules\\pkg\\bin\\cli.js', 'exec'])

    assert.throws(
      () =>
        launchPlan('C:\\tools\\missing.cmd', [], 'win32', () => {
          throw new Error('ENOENT')
        }),
      /could not be read/,
    )
    assert.throws(
      () => launchPlan('C:\\tools\\bad.cmd', [], 'win32', () => 'bad'),
      /not a script Adamant knows/,
    )

    const fakeChild = Object.assign(new EventEmitter(), { pid: undefined })
    runInBackground(fakeChild)
  })

  it('validates OpenRouter key check and filters tool-capable models', async () => {
    const info = await checkOpenRouterKey(
      'sk-or-test',
      async () =>
        new Response(
          JSON.stringify({ data: { label: 'k', usage: 1, limit: 10, limit_remaining: 9 } }),
          {
            status: 200,
          },
        ),
    )
    assert.equal(info.limit_remaining, 9)

    await assert.rejects(
      () => checkOpenRouterKey('bad', async () => new Response('nope', { status: 401 })),
      /did not accept/,
    )
    await assert.rejects(
      () => checkOpenRouterKey('err', async () => new Response('err', { status: 503 })),
      /could not answer/,
    )

    const models = await openRouterModels(
      'sk-or',
      async () =>
        new Response(
          JSON.stringify({
            data: [
              {
                id: 'anthropic/claude-4',
                name: 'Claude 4',
                supported_parameters: ['tools', 'reasoning'],
              },
              {
                id: 'openai/gpt-4o-mini',
                name: 'GPT-4o mini',
                supported_parameters: ['tools'],
              },
              {
                id: 'no-tools/model',
                name: 'No Tools',
                supported_parameters: ['temperature'],
              },
            ],
          }),
          { status: 200 },
        ),
    )
    assert.equal(models.length, 2)
    assert.deepEqual(models[0]?.efforts, ['low', 'medium', 'high'])
    assert.deepEqual(models[1]?.efforts, [])
  })
})
