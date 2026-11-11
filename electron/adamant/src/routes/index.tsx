import { createFileRoute } from '@tanstack/react-router'
import { HomePage } from '@/components/home/home-page'
import { WorkspaceChip } from '@/components/worktree/workspace-chip'

export const Route = createFileRoute('/')({
  component: HomeRoute,
})

function HomeRoute() {
  return <HomePage workspaceSlot={<WorkspaceChip />} />
}
