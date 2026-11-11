import { createFileRoute } from '@tanstack/react-router'
import { WorkspaceSurface } from '@/components/workspace/workspace-surface'

export const Route = createFileRoute('/workspaces/$workspaceKey')({
  component: WorkspaceRoute,
})

function WorkspaceRoute() {
  const { workspaceKey } = Route.useParams()
  return <WorkspaceSurface workspaceKey={workspaceKey} />
}
