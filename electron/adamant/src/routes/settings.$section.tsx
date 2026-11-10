import { createFileRoute, redirect } from '@tanstack/react-router'
import { SettingsSurface } from '@/components/settings/settings-surface'
import { isSettingsSectionId } from '@/lib/settings-sections'

export const Route = createFileRoute('/settings/$section')({
  // One route for every section: the id is checked here, so a stale remembered path lands on
  // General instead of an empty page.
  beforeLoad: ({ params }) => {
    if (!isSettingsSectionId(params.section)) {
      throw redirect({ to: '/settings/$section', params: { section: 'general' }, replace: true })
    }
  },
  component: SettingsRoute,
})

function SettingsRoute() {
  const { section } = Route.useParams()
  return <SettingsSurface section={isSettingsSectionId(section) ? section : 'general'} />
}
