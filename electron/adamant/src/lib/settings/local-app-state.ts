import { type LocalSettingsKey } from '@adamant/shared'

/**
 * The one saved store "Clear local app state" leaves alone: whether this window is in the sample
 * session. A live sign-in is not in these stores at all (main holds it), so keeping this key
 * makes "you stay signed in" true for the sample session as well.
 */
const KEPT_KEY: LocalSettingsKey = 'adamant:session'

/** The saved stores a reset removes: every one of them but the session mode. */
export function localAppStateKeysToClear(
  keys: ReadonlyArray<LocalSettingsKey>,
): LocalSettingsKey[] {
  return keys.filter((key) => key !== KEPT_KEY)
}
