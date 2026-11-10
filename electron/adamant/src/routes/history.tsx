import { createFileRoute } from '@tanstack/react-router'
import { HistorySurface } from '@/components/surfaces/history-surface'

export const Route = createFileRoute('/history')({
  component: HistorySurface,
})
