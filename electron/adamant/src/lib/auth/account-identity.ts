import { type ApiUser } from '@adamant/shared'

/**
 * A GitHub account draws its picture and its name. The address is stored for
 * linking accounts and is not drawn.
 */
export function showsAccountEmail(user: ApiUser): boolean {
  return !user.providers.includes('github')
}
