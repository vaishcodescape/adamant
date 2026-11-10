import { createFileRoute } from '@tanstack/react-router'
import { HomePlaceholder } from '@/components/surfaces/home-placeholder'

export const Route = createFileRoute('/')({
  component: HomePlaceholder,
})
