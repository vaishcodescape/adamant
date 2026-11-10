// Ported from traycer clients/gui-app/src/lib/commands/sources/help.source.ts (MIT). Reporting an
// issue through Traycer's desktop dialog is a dropped feature. What remains is the keybindings
// reference and the public repository, which main's navigation guard opens in the system browser.
import { type CommandItem, type ReactCommandSource } from '@/lib/commands/types'
import { isSettingsSectionVisible } from '@/lib/settings-sections'

const REPOSITORY_URL = 'https://github.com/vaishcodescape/adamant'

export const helpSource: ReactCommandSource = {
  id: 'help',
  useItems: (): ReadonlyArray<CommandItem> => {
    const keybindingsAvailable = isSettingsSectionVisible('keybindings')
    const items: Array<CommandItem> = []
    if (keybindingsAvailable) {
      items.push({
        id: 'help:keybindings',
        label: 'Keyboard shortcuts',
        description: 'Open Settings ▸ Keybindings.',
        keywords: ['help', 'keybindings', 'shortcuts', 'hotkeys'],
        group: 'help',
        scope: 'help',
        shortcut: null,
        actionId: null,
        run: (ctx) => ctx.router.navigateSettingsSection('keybindings'),
        subpage: null,
      })
    }
    items.push({
      id: 'help:repository',
      label: 'Open the GitHub repository',
      description: null,
      keywords: ['help', 'github', 'source', 'repository'],
      group: 'help',
      scope: 'help',
      shortcut: null,
      actionId: null,
      run: () => {
        window.open(REPOSITORY_URL, '_blank')
      },
      subpage: null,
    })
    return items
  },
}
