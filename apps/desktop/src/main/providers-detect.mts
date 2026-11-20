import { PROVIDER_BINARIES } from '../../../../packages/contract/src/providers.ts'

export { PROVIDER_BINARIES }
import type { DetectedProvider, ProviderId } from '@adamant/desktop-contract'

/**
 * Directories to look in: PATH, then the places these CLIs install to that a Finder-launched
 * app's PATH leaves out. Pure, so the lookup order can be tested without a filesystem.
 */
export function providerSearchDirs(
  env: Record<string, string | undefined>,
  home: string,
  platform: string,
): string[] {
  const separator = platform === 'win32' ? ';' : ':'
  const fromPath = (env.PATH ?? '').split(separator).filter((dir) => dir.length > 0)
  const extra =
    platform === 'win32'
      ? [`${home}\\AppData\\Roaming\\npm`, `${home}\\.local\\bin`]
      : [`${home}/.local/bin`, `${home}/.claude/local`, '/opt/homebrew/bin', '/usr/local/bin']
  return [...new Set([...fromPath, ...extra])]
}

export function providerBinaryNames(id: ProviderId, platform: string): string[] {
  const base = PROVIDER_BINARIES[id]
  // A native binary first: it starts directly, where an npm shim has to be resolved to its script.
  return platform === 'win32' ? [`${base}.exe`, `${base}.cmd`, base] : [base]
}

/** Finds each provider's binary with the given existence check; spawns nothing. */
export function detectProviders(
  ids: readonly ProviderId[],
  dirs: readonly string[],
  platform: string,
  exists: (path: string) => boolean,
): DetectedProvider[] {
  const join = platform === 'win32' ? '\\' : '/'
  return ids.map((id) => {
    if (id === 'openrouter') return { id, installed: true, path: null }
    for (const dir of dirs) {
      for (const name of providerBinaryNames(id, platform)) {
        const candidate = `${dir}${join}${name}`
        if (exists(candidate)) return { id, installed: true, path: candidate }
      }
    }
    return { id, installed: false, path: null }
  })
}
