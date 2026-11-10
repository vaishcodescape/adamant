// Stands in for traycer clients/gui-app/src/lib/routes.ts (MIT): Adamant's route paths.

export const LANDING_ROUTE = '/'
export const HISTORY_ROUTE = '/history'
export const SETTINGS_ROUTE_PREFIX = '/settings'

export function healPathname(runId: string): string {
  return `/heals/${encodeURIComponent(runId)}`
}

export function repositoryPathname(repoId: string): string {
  return `/repositories/${encodeURIComponent(repoId)}`
}

/** The pathname of a stored href, without its search or hash. */
export function hrefPathname(href: string | undefined): string {
  if (href === undefined) return ''
  const end = href.search(/[?#]/)
  return end === -1 ? href : href.slice(0, end)
}
