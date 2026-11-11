import path from 'node:path'
import os from 'node:os'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'

const Settings = z.object({
  databaseUrl: z.url(),
  directUrl: z.url(),
  hostId: z.uuid(),
  maxAgents: z.coerce.number().int().min(1).max(32).default(4),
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
  if (!env.DATABASE_URL)
    throw new Error('DATABASE_URL is required; run Neon setup and db:migrate first')
  const hostId = env.ADAMANT_HOST_ID ?? (await hostIdentity(directory))
  const { userId, ...settings } = Settings.parse({
    databaseUrl: env.DATABASE_URL,
    directUrl: env.DATABASE_URL_UNPOOLED ?? env.DATABASE_URL,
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
