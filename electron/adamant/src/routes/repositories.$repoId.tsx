import { createFileRoute } from '@tanstack/react-router'
import { RepositoryPlaceholderSurface } from '@/components/surfaces/repository-placeholder-surface'

export const Route = createFileRoute('/repositories/$repoId')({
  component: RepositoryRoute,
})

function RepositoryRoute() {
  const { repoId } = Route.useParams()
  return <RepositoryPlaceholderSurface repoId={repoId} />
}
