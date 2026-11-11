import { createFileRoute } from '@tanstack/react-router'
import { HealSurface } from '@/components/heals/heal-surface'

export const Route = createFileRoute('/heals/$runId')({
  component: HealRoute,
})

function HealRoute() {
  const { runId } = Route.useParams()
  return <HealSurface runId={runId} />
}
