// What the Repair prompt reads out of its text: the commit to heal, and the repository a pasted
// GitHub link names. Pure and import-free, so the composer and its test share one set of rules.

/** The two halves of `owner/name`, as GitHub writes a repository. */
export interface RepositorySlug {
  readonly owner: string
  readonly name: string
}

export interface RepairTarget {
  /** The full commit SHA in the text, lower-cased, or null when there is none. */
  readonly sha: string | null
  /** The repository a GitHub link in the text names, or null when the text has no such link. */
  readonly repository: RepositorySlug | null
}

// The same two lengths `COMMIT_SHA` in lib/api/data-client.ts accepts (SHA-1 and SHA-256), found
// anywhere in the text. The guards on both sides keep a longer hex run, or a word that happens
// to contain forty hex characters, from being cut down to something that looks like a commit.
const FULL_SHA = /(?<![0-9a-z])(?:[0-9a-f]{64}|[0-9a-f]{40})(?![0-9a-z])/i

// `github.com/<owner>/<name>` and whatever path follows it. The scheme is optional because a
// link copied out of a terminal often lacks one; the guard in front keeps `gist.github.com` and
// `api.github.com`, whose first two segments are not a repository, from matching.
const GITHUB_LINK =
  /(?<![a-z0-9.-])(?:https?:\/\/)?(?:www\.)?github\.com\/([a-z0-9](?:[a-z0-9-]*[a-z0-9])?)\/([a-z0-9._-]+)(\S*)/gi

function repositoryName(segment: string): string {
  // A link at the end of a sentence drags the full stop in; a clone URL ends in `.git`.
  return segment.replace(/\.+$/, '').replace(/\.git$/i, '')
}

/**
 * Reads a commit SHA and, when the text holds a GitHub link, the repository it points at.
 * A link that carries a full SHA wins over a bare SHA elsewhere in the text, because that pair
 * is known to belong together.
 */
export function parseRepairTarget(text: string): RepairTarget {
  let repository: RepositorySlug | null = null
  for (const match of text.matchAll(GITHUB_LINK)) {
    const owner = match[1]
    const name = repositoryName(match[2] ?? '')
    if (owner === undefined || name.length === 0) continue
    const slug: RepositorySlug = { owner, name }
    const linked = FULL_SHA.exec(match[3] ?? '')
    if (linked !== null) return { sha: linked[0].toLowerCase(), repository: slug }
    repository ??= slug
  }
  const bare = FULL_SHA.exec(text)
  return { sha: bare === null ? null : bare[0].toLowerCase(), repository }
}

export function isSameRepository(a: RepositorySlug | null, b: RepositorySlug | null): boolean {
  if (a === null || b === null) return a === b
  // GitHub treats owner and repository names as case-insensitive.
  return (
    a.owner.toLowerCase() === b.owner.toLowerCase() && a.name.toLowerCase() === b.name.toLowerCase()
  )
}

/** The connected repository a link names, or null when it names none of them. */
export function findRepository<T extends RepositorySlug>(
  repositories: ReadonlyArray<T>,
  slug: RepositorySlug | null,
): T | null {
  if (slug === null) return null
  return repositories.find((repository) => isSameRepository(repository, slug)) ?? null
}

/**
 * Why Repair cannot send right now, or null when it can. The order is the order a user fixes
 * them in: a repository first, then the commit, and only then is a send in flight.
 */
export function repairBlockedReason(input: {
  readonly hasRepository: boolean
  readonly sha: string | null
  readonly starting: boolean
}): string | null {
  if (!input.hasRepository) return 'Choose a repository'
  if (input.sha === null) return 'Paste a full 40-character commit SHA'
  if (input.starting) return 'Starting…'
  return null
}
