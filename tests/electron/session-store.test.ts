import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it } from 'node:test'

it('revokes the persisted session when signing out during a cold restore', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'adamant-session-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const file = join(directory, 'session.bin')
  await writeFile(file, 'previous-token')

  const storeUrl = new URL('../../apps/desktop/src/main/session-store.ts', import.meta.url).href
  const electron = `
    export const app = { getPath: () => ${JSON.stringify(directory)} }
    export const safeStorage = {
      isEncryptionAvailable: () => true,
      encryptString: (value) => Buffer.from(value),
      decryptString: (value) => value.toString(),
    }
  `
  const hook = registerHooks({
    resolve(name, context, next) {
      if (context.parentURL === storeUrl && name === 'electron') {
        return { url: 'data:text/javascript,' + encodeURIComponent(electron), shortCircuit: true }
      }
      return next(name, context)
    },
  })
  t.after(() => hook.deregister())
  const store = await import(storeUrl)

  const restoring = store.loadToken()
  const revoked = store.clearToken()
  assert.equal(await store.loadToken(), null)
  const saved = store.saveToken('replacement-token')

  assert.equal(await revoked, 'previous-token')
  assert.notEqual(await restoring, 'previous-token')
  await saved
  assert.equal(await store.loadToken(), 'replacement-token')
  assert.equal(await readFile(file, 'utf8'), 'replacement-token')
})
