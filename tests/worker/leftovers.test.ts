import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { removeStaleDirs } from '../../server/worker/leftovers.ts'

const DAY = 24 * 60 * 60_000

async function root() {
  const dir = await mkdtemp(path.join(tmpdir(), 'adamant-leftovers-test-'))
  const make = async (name: string, ageMs: number) => {
    const folder = path.join(dir, name)
    await mkdir(folder)
    const when = new Date(Date.now() - ageMs)
    await utimes(folder, when, when)
  }
  return { dir, make }
}

describe('abandoned folders', () => {
  it('removes old run checkouts and keeps recent ones and the caches', async () => {
    const { dir, make } = await root()
    try {
      await make('run-old', 3 * DAY)
      await make('run-new', 60_000)
      await make('.cache', 30 * DAY)
      await writeFile(path.join(dir, 'stray-file'), 'x')

      const removed = await removeStaleDirs(dir, { maxAgeMs: DAY, skip: ['.cache'] })

      assert.deepEqual(removed, ['run-old'])
      assert.deepEqual((await readdir(dir)).sort(), ['.cache', 'run-new', 'stray-file'])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('touches only folders with the given prefix in a shared directory', async () => {
    const { dir, make } = await root()
    try {
      await make('adamant-cli-abc', 3 * DAY)
      await make('someone-elses', 3 * DAY)

      const removed = await removeStaleDirs(dir, { maxAgeMs: DAY, prefix: 'adamant-cli-' })

      assert.deepEqual(removed, ['adamant-cli-abc'])
      assert.deepEqual(await readdir(dir), ['someone-elses'])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('does nothing when the directory does not exist', async () => {
    assert.deepEqual(
      await removeStaleDirs(path.join(tmpdir(), 'adamant-no-such-dir'), { maxAgeMs: DAY }),
      [],
    )
  })
})
