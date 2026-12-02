import { findCli } from '../../server/agent/providers/cli.ts'
import { PROVIDER_IDS } from '../../packages/contract/src/providers.ts'

/**
 * The binary name `findCli` looks for per provider, read back through its lookup: the first name
 * it tries, without the `.exe`/`.cmd` Windows adds. Later tries differ by platform (Cursor's own
 * folder holds `agent.exe` on Windows), so the last one is not the provider's name.
 */
export function CLI_SEARCH_NAMES(): Record<string, string> {
  const names: Record<string, string> = {}
  for (const id of PROVIDER_IDS) {
    let looked = ''
    findCli(id, { PATH: '/x', HOME: '/h' }, (path) => {
      if (!looked) looked = (path.split(/[/\\]/).at(-1) ?? '').replace(/\.(?:exe|cmd)$/i, '')
      return false
    })
    names[id] = looked
  }
  return names
}
