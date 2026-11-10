import { BookMarked } from 'lucide-react'
import { repositoryPathname } from '@/lib/routes'
import { type RepositoryEntry } from '@/stores/heals/heal-directory-store'
import { type HeaderTab } from '@/stores/tabs/types'

/** A repository tab: the repository's health, what broke and what fixed it (P2b fills it). */
export function repositoryHeaderTab(
  repoId: string,
  entry: RepositoryEntry | null,
): Extract<HeaderTab, { kind: 'repository' }> {
  return {
    kind: 'repository',
    id: repoId,
    repositoryId: repoId,
    route: repositoryPathname(repoId),
    name: entry === null ? 'Repository' : `${entry.owner}/${entry.name}`,
    icon: BookMarked,
    canClose: true,
    canDuplicate: false,
    canOpenInNewWindow: false,
  }
}

export function isRepositoryPath(pathname: string): boolean {
  return pathname.startsWith('/repositories/')
}

export function repositoryIdFromPath(pathname: string): string | null {
  if (!isRepositoryPath(pathname)) return null
  const id = decodeURIComponent(pathname.slice('/repositories/'.length).split('/')[0] ?? '')
  return id.length > 0 ? id : null
}
