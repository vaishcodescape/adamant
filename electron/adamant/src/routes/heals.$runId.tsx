import { createFileRoute } from '@tanstack/react-router'
import { HealPlaceholderSurface } from '@/components/surfaces/heal-placeholder-surface'

export const Route = createFileRoute('/heals/$runId')({
  component: HealRoute,
})

function HealRoute() {
  const { runId } = Route.useParams()
  return <HealPlaceholderSurface runId={runId} />
}
