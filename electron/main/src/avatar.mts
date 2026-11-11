/**
 * The signed-in account's picture. The renderer's CSP allows images from `'self'` and `data:`
 * only, so main fetches the picture and hands it over as a `data:` URL. The request carries the
 * public GitHub login and nothing else: no session token, no cookie.
 */

/** GitHub login: 1 to 39 letters, digits, or single hyphens (as `GithubOwnerSchema`). */
const GITHUB_LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/

/** Where GitHub serves avatars from: the profile redirect, then its image host. */
const AVATAR_HOSTS: ReadonlySet<string> = new Set(['github.com', 'avatars.githubusercontent.com'])

const IMAGE_TYPES: ReadonlySet<string> = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
])

/** A 96px avatar is a few kilobytes; this bounds a response that is not one. */
export const AVATAR_MAX_BYTES = 512 * 1024

/** The public avatar of a GitHub login, or null when the name is not a login. */
export function githubAvatarUrl(login: string, size: number): string | null {
  if (!GITHUB_LOGIN.test(login)) return null
  return `https://github.com/${login}.png?size=${size}`
}

/**
 * The GitHub login stored on an Adamant account. Sign-in keeps it as `github_<login>`
 * so it cannot collide with a Google account; that key is not itself a login, and
 * GitHub would not serve a picture for it.
 */
export function githubLogin(username: string): string | null {
  const login = username.startsWith('github_') ? username.slice('github_'.length) : username
  return githubAvatarUrl(login, 1) === null ? null : login
}

/** Whether a response came from GitHub over https, wherever the redirect ended. */
export function isAvatarHost(url: string): boolean {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' && AVATAR_HOSTS.has(parsed.hostname)
  } catch {
    return false
  }
}

/** The picture as a `data:` URL, or null when the response is not a small image. */
export function avatarDataUrl(contentType: string | null, bytes: Uint8Array): string | null {
  const type = (contentType ?? '').split(';')[0]?.trim().toLowerCase() ?? ''
  if (!IMAGE_TYPES.has(type)) return null
  if (bytes.byteLength === 0 || bytes.byteLength > AVATAR_MAX_BYTES) return null
  return `data:${type};base64,${Buffer.from(bytes).toString('base64')}`
}
