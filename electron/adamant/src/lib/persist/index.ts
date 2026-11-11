export { PERSIST_PREFIX, STORE_KEYS, persistKey, recordMapStoragePrefix } from './keys'
export { localSettingsStorage } from './local-settings-storage'

export const CURRENT_PERSIST_VERSION = 1

export const basePersistOptions = <Name extends string>(name: Name) =>
  ({ name, version: CURRENT_PERSIST_VERSION }) as const

/** No-op: a single window never sees another window's writes to its own store. */
export function installCrossWindowRehydrate(_store: unknown, _key: string): void {}
