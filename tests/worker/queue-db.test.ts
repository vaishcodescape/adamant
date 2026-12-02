import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { it } from 'node:test'
import { run, type WorkerEvents } from 'graphile-worker'
import {
  enqueueGithubSync,
  GITHUB_SYNC_JOB,
  GITHUB_SYNC_TASK,
} from '../../server/api/services/jobs.ts'
import { createDb } from '../../server/db/client.ts'

const url = process.env.ADAMANT_TEST_DATABASE_URL

it(
  'wakes a free worker for a heal while a second GitHub sync waits for the first',
  { skip: url ? false : 'ADAMANT_TEST_DATABASE_URL is not set' },
  async () => {
    const db = createDb(url ?? '')
    const events: WorkerEvents = new EventEmitter()
    const tasks = new EventEmitter()
    const signal = AbortSignal.timeout(10_000)
    let finished = () => {}
    const holdSync = new Promise<void>((resolve) => {
      finished = resolve
    })
    let syncStarts = 0
    let idleSlots = 0

    events.on('pool:listen:success', ({ client }) => {
      // Graphile emits the event just before issuing LISTEN. Queue this query after it.
      queueMicrotask(() => {
        client.query('select 1').then(
          () => tasks.emit('listening'),
          (error: unknown) => tasks.emit('error', error),
        )
      })
    })
    events.on('worker:getJob:empty', () => {
      if (++idleSlots === 2) tasks.emit('idle')
    })

    let runner: Awaited<ReturnType<typeof run>> | undefined
    try {
      const ready = Promise.all([
        once(tasks, 'listening', { signal }),
        once(tasks, 'idle', { signal }),
      ])
      const [started] = await Promise.all([
        run({
          connectionString: url ?? '',
          concurrency: 2,
          pollInterval: 60_000,
          noHandleSignals: true,
          parsedCronItems: [],
          events,
          taskList: {
            [GITHUB_SYNC_TASK]: async () => {
              tasks.emit('sync', ++syncStarts)
              await holdSync
            },
            queue_test_heal: () => {
              tasks.emit('heal')
            },
          },
        }).then((started) => (runner = started)),
        ready,
      ])

      const firstSync = once(tasks, 'sync', { signal })
      await enqueueGithubSync(db)
      assert.deepEqual(await firstSync, [1])

      const heal = once(tasks, 'heal', { signal })
      await started.addJob(GITHUB_SYNC_TASK, {}, GITHUB_SYNC_JOB)
      await started.addJob('queue_test_heal', {})
      await heal
      assert.equal(syncStarts, 1)

      const nextSync = once(tasks, 'sync', { signal })
      finished()
      assert.deepEqual(await nextSync, [2])
    } finally {
      finished()
      await runner?.stop()
      await db.$client.end()
    }
  },
)
