import { SETTINGS_SECTIONS } from '@/lib/settings-sections'

export const SETTINGS_PATHS: ReadonlySet<string> = new Set(
  SETTINGS_SECTIONS.map((section) => section.id),
)
