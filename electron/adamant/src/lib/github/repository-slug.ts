import { parseRepairTarget, type RepositorySlug } from '@/lib/composer/repair-target'

// GitHub's own rules for the two halves, the same ones main checks before it asks the API: an
// owner is 1 to 39 letters, digits or single hyphens; a repository name is up to 100 letters,
// digits, dots, hyphens or underscores, does not start with a dot and does not end in `.git`.
const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/
const NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/

/**
 * The repository a person typed or pasted: `owner/name`, or a GitHub link to it. Null for
 * anything that does not name exactly one repository, so the caller can say what to type
 * instead of sending a guess to the API.
 */
export function parseRepositorySlug(text: string): RepositorySlug | null {
  const trimmed = text.trim()
  if (trimmed.length === 0) return null
  const linked = parseRepairTarget(trimmed).repository
  const parts = linked === null ? trimmed.split('/') : [linked.owner, linked.name]
  const [owner, rawName] = parts
  if (owner === undefined || rawName === undefined || parts.length !== 2) return null
  const name = rawName.replace(/\.git$/i, '')
  if (!OWNER.test(owner) || !NAME.test(name) || name.toLowerCase().endsWith('.git')) return null
  return { owner, name }
}
