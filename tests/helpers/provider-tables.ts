import { findCli } from '../../server/agent/providers/cli.ts'
import { PROVIDER_IDS } from '../../packages/contract/src/providers.ts'

/** The binary name `findCli` looks for per provider, read back through its lookup. */
export function CLI_SEARCH_NAMES(): Record<string, string> {
  const names: Record<string, string> = {}
  for (const id of PROVIDER_IDS) {
    let looked = ''
    findCli(id, { PATH: '/x', HOME: '/h' }, (path) => {
      looked = path.split(/[/\\]/).at(-1) ?? ''
      return false
    })
    names[id] = looked
  }
  return names
}
