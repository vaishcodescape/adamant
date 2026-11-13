import { createFileRoute } from '@tanstack/react-router'
import { RepositorySurface } from '@/components/repositories/repository-surface'

export const Route = createFileRoute('/repositories/$repoId')({
  component: RepositoryRoute,
})

function RepositoryRoute() {
  const { repoId } = Route.useParams()
  return <RepositorySurface repoId={repoId} />
}
