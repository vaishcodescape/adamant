import { type ReactNode } from 'react'
import { useHealDirectoryStore, useRepositoryEntry } from '@/stores/heals/heal-directory-store'
import { SurfacePlaceholder } from '@/components/surfaces/surface-placeholder'
import { RollingNumber } from '@/components/ui/rolling-number'

/** A repository tab until its page lands (P2b): the name, and how many heals it has had. */
export function RepositoryPlaceholderSurface(props: { readonly repoId: string }): ReactNode {
  const repository = useRepositoryEntry(props.repoId)
  const heals = useHealDirectoryStore(
    (state) =>
      Object.values(state.heals).filter((heal) => heal.repositoryId === props.repoId).length,
  )
  return (
    <SurfacePlaceholder
      title={repository === null ? 'Repository' : `${repository.owner}/${repository.name}`}
      note="The repository page lands in P2b: health, what broke and what fixed it."
    >
      <div className="flex items-center gap-2 text-ui-sm text-muted-foreground">
        <span
          aria-hidden
          className="size-2 rounded-full"
          style={{ backgroundColor: repository?.color ?? 'currentColor' }}
        />
        <RollingNumber value={heals} className="tabular-nums text-foreground" testId={undefined} />
        {heals === 1 ? 'heal' : 'heals'}
        {repository === null ? null : <span>· {repository.defaultBranch}</span>}
      </div>
    </SurfacePlaceholder>
  )
}
