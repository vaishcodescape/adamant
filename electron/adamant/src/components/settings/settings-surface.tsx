// Ported from traycer clients/gui-app/src/components/settings/settings-surface.tsx (MIT). Adamant's
// route names the section (`/settings/$section`), so the surface takes it as a prop instead of
// reading the path; the phone drill-down is gone with the mobile shell (dropped).
import { SettingsSidebar } from '@/components/settings/settings-sidebar'
import { SettingsPanelForSection } from '@/components/settings/settings-modal-content'
import { isSettingsSectionVisible, type SettingsSectionId } from '@/lib/settings-sections'
import './settings-touch-targets.css'

/** The full-page Settings a promoted Settings tab shows. The route selects its section. */
export function SettingsSurface(props: { readonly section: SettingsSectionId }) {
  // A remembered path can name a section this build does not offer; the rail
  // would then have no row for the panel on screen, so it falls back to General.
  const section = isSettingsSectionVisible(props.section) ? props.section : 'general'
  return (
    <div
      data-settings-touch-scope
      data-testid="settings-surface"
      className="flex min-h-0 min-w-0 flex-1 bg-background text-foreground"
    >
      <SettingsSidebar mode={{ kind: 'route' }} variant="rail" />
      {/* The pane a page result scrolls to the top: see
          `useSettingsAnchorReveal`. Marked here, by the surface, rather than
          by each panel, so a bespoke panel cannot opt out of it. */}
      <div data-settings-panel-pane className="min-h-0 min-w-0 flex-1 overflow-y-auto">
        <SettingsPanelForSection section={section} />
      </div>
    </div>
  )
}
