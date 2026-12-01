import { homedir } from 'node:os'
import { cliSearchDirs } from '../../../../server/agent/providers/cli-search.ts'

/**
 * PATH with the folders tools install to added after it. A Mac app opened from Finder or the
 * Dock starts with launchd's PATH (`/usr/bin:/bin:/usr/sbin:/sbin`), not the login shell's, so
 * `gh`, `docker` and `git` from Homebrew were not found: GitHub activity and a heal's failure
 * logs came back empty, as if nothing had failed.
 */
export function toolPath(env: NodeJS.ProcessEnv, home: string): string {
  return cliSearchDirs(env, home, 'darwin').join(':')
}

// Imported first in index.ts, so every child process the app starts inherits it. Windows apps
// already get the user's PATH.
if (process.platform !== 'win32') process.env.PATH = toolPath(process.env, homedir())
