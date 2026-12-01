import type { DetectedProvider, ProviderId } from '@adamant/desktop-contract'
import { PROVIDER_BINARIES } from '../../../../packages/contract/src/providers.ts'
import {
  cliSearchDirs,
  isProviderBinary,
  providerBinaryNames,
  resolveProviderBinary,
} from '../../../../server/agent/providers/cli-search.ts'

export { PROVIDER_BINARIES, isProviderBinary, providerBinaryNames }

/** Directories to look in. See `cliSearchDirs`. */
export function providerSearchDirs(
  env: Record<string, string | undefined>,
  home: string,
  platform: string,
): string[] {
  return cliSearchDirs(env, home, platform)
}

/** Finds each provider's binary with the given existence check; spawns nothing. */
export function detectProviders(
  ids: readonly ProviderId[],
  dirs: readonly string[],
  platform: string,
  exists: (path: string) => boolean,
): DetectedProvider[] {
  return ids.map((id) => {
    if (id === 'openrouter') return { id, installed: true, path: null }
    const found = resolveProviderBinary(id, dirs, platform, exists, (dir, name) => `${dir}/${name}`)
    if (found === null) return { id, installed: false, path: null }
    return { id, installed: true, path: found }
  })
}
