import { databaseUrl, directDatabaseUrl } from '../db/url.ts'
import path from 'node:path'
import os from 'node:os'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'

/**
 * How many agents run at once when nothing says otherwise. Each is a CLI that edits, installs and
 * runs tests: about a gigabyte and several cores at its peak. One per four cores and per eight
 * gigabytes, whichever allows fewer, between one and four: an 8 GB laptop runs one, a 16 GB
 * eight-core machine two, a large workstation four.
 */
export function defaultMaxAgents(
  cores: number = os.availableParallelism(),
  memoryBytes: number = os.totalmem(),
): number {
  const byCores = Math.floor(cores / 4)
  const byMemory = Math.floor(memoryBytes / (8 * 1024 ** 3))
  return Math.min(4, Math.max(1, Math.min(byCores, byMemory)))
}

const Settings = z.object({
  databaseUrl: z.url(),
  directUrl: z.url(),
  hostId: z.uuid(),
  maxAgents: z.coerce.number().int().min(1).max(32).default(defaultMaxAgents),
  taskTimeoutMs: z.coerce.number().int().min(1).max(3_600_000).default(300_000),
  userId: z.uuid().optional(),
})

/** Only an installation identifier and disposable Git worktrees remain on disk. */
async function hostIdentity(directory: string): Promise<string> {
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const file = path.join(directory, 'host-id')
  try {
    return z.uuid().parse((await readFile(file, 'utf8')).trim())
  } catch (error) {
    if (!(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT'))
      throw error
  }
  const id = randomUUID()
  try {
    await writeFile(file, id, { flag: 'wx', mode: 0o600 })
    return id
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'EEXIST')
      return z.uuid().parse((await readFile(file, 'utf8')).trim())
    throw error
  }
}

export async function localHostSettings(env = process.env, stateDirectory?: string) {
  const directory =
    stateDirectory ??
    env.ADAMANT_LOCAL_STATE_DIR ??
    path.join(os.homedir(), '.adamant', 'local-host')
  if (!path.isAbsolute(directory))
    throw new Error('ADAMANT_LOCAL_STATE_DIR must be an absolute path')
  const url = databaseUrl(env)
  if (!url) throw new Error('NEON_DATABASE_URL is required; run Neon setup and db:migrate first')
  const hostId = env.ADAMANT_HOST_ID ?? (await hostIdentity(directory))
  const { userId, ...settings } = Settings.parse({
    databaseUrl: url,
    directUrl: directDatabaseUrl(env) ?? url,
    hostId,
    maxAgents: env.ADAMANT_LOCAL_MAX_AGENTS,
    taskTimeoutMs: env.ADAMANT_LOCAL_TASK_TIMEOUT_MS,
    userId: env.ADAMANT_USER_ID,
  })
  return {
    ...(userId ? { userId } : {}),
    workspaceRoot: path.join(directory, 'worktrees'),
    ...settings,
  }
}
