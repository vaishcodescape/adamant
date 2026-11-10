// Stands in for traycer clients/gui-app/src/stores/tabs/settings-paths.ts (MIT): the section
// slugs a remembered Settings tab path may name, derived from Adamant's section list.
import { SETTINGS_SECTIONS } from '@/lib/settings-sections'

export const SETTINGS_PATHS: ReadonlySet<string> = new Set(
  SETTINGS_SECTIONS.map((section) => section.id),
)
