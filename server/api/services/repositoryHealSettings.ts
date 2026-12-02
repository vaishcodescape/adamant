import { and, gt, inArray } from 'drizzle-orm'
import {
  DEFAULT_REPOSITORY_HEAL_SETTINGS,
  HEAL_WINDOW_MS,
  RepositoryHealSettingsSchema,
  healAllowance,
  type RepositoryHealSettings,
  type RepositoryHealStatus,
} from '@adamant/contract'
import { repositories, repositoryHealSettings, runs, type Db } from '../../db/client.ts'
import { countsTowardHealLimit } from './heal-limit.ts'
import { accessibleRepositories } from './repositoryAccess.ts'

type SettingsRow = typeof repositoryHealSettings.$inferSelect

function settingsOf(row: SettingsRow | undefined): RepositoryHealSettings {
  return RepositoryHealSettingsSchema.parse(
    row
      ? {
          automatic: row.automatic,
          modelSettings: row.modelSettings,
          maxHealsPerDay: row.maxHealsPerDay,
        }
      : DEFAULT_REPOSITORY_HEAL_SETTINGS,
  )
}

export function createRepositoryHealSettingsStore(db: Db) {
  /** The repositories among `ids` whose installation this user owns or installed. */
  async function manageable(userId: string, ids: ReadonlyArray<string>): Promise<Set<string>> {
    if (ids.length === 0) return new Set()
    const rows = await db
      .select({ id: repositories.id })
      .from(repositories)
      .where(
        and(
          inArray(repositories.id, [...ids]),
          inArray(repositories.id, accessibleRepositories(db, userId)),
        ),
      )
    return new Set(rows.map((row) => row.id))
  }

  /** Each repository's settings and how much of its daily limit the last 24 hours used. */
  async function statuses(
    userId: string,
    ids: ReadonlyArray<string>,
  ): Promise<RepositoryHealStatus[]> {
    if (ids.length === 0) return []
    const now = new Date()
    const [settingsRows, recentRuns, canManage] = await Promise.all([
      db
        .select()
        .from(repositoryHealSettings)
        .where(inArray(repositoryHealSettings.repositoryId, [...ids])),
      db
        .select({ repositoryId: runs.repositoryId, createdAt: runs.createdAt })
        .from(runs)
        .where(
          and(
            inArray(runs.repositoryId, [...ids]),
            gt(runs.createdAt, new Date(now.getTime() - HEAL_WINDOW_MS)),
            countsTowardHealLimit,
          ),
        ),
      manageable(userId, ids),
    ])
    const settingsById = new Map(settingsRows.map((row) => [row.repositoryId, row]))
    const runsById = new Map<string, Date[]>()
    for (const run of recentRuns) {
      runsById.set(run.repositoryId, [...(runsById.get(run.repositoryId) ?? []), run.createdAt])
    }
    return ids.map((repositoryId) => {
      const settings = settingsOf(settingsById.get(repositoryId))
      const allowance = healAllowance(settings, runsById.get(repositoryId) ?? [], now)
      return {
        ...settings,
        repositoryId,
        healsLast24h: allowance.used,
        nextHealAt: allowance.nextHealAt?.toISOString() ?? null,
        canManage: canManage.has(repositoryId),
      }
    })
  }

  return {
    async read(userId: string, repositoryId: string): Promise<RepositoryHealStatus | null> {
      if (!(await manageable(userId, [repositoryId])).has(repositoryId)) return null
      const [status] = await statuses(userId, [repositoryId])
      return status ?? null
    },
    async readAll(userId: string): Promise<RepositoryHealStatus[]> {
      const rows = await accessibleRepositories(db, userId)
      return statuses(userId, [...new Set(rows.map((row) => row.id))])
    },
    async canManage(userId: string, repositoryId: string): Promise<boolean> {
      return (await manageable(userId, [repositoryId])).has(repositoryId)
    },
    async write(
      repositoryId: string,
      settings: RepositoryHealSettings,
    ): Promise<RepositoryHealSettings> {
      const parsed = RepositoryHealSettingsSchema.parse(settings)
      await db
        .insert(repositoryHealSettings)
        .values({ repositoryId, ...parsed })
        .onConflictDoUpdate({
          target: repositoryHealSettings.repositoryId,
          set: { ...parsed, updatedAt: new Date() },
        })
      return parsed
    },
    /** Switches healing off on every repository this user may manage; returns how many. */
    async stopAll(userId: string): Promise<number> {
      const rows = await accessibleRepositories(db, userId)
      const ids = [...new Set(rows.map((row) => row.id))]
      if (ids.length === 0) return 0
      await db
        .insert(repositoryHealSettings)
        .values(ids.map((repositoryId) => ({ repositoryId, automatic: false })))
        .onConflictDoUpdate({
          target: repositoryHealSettings.repositoryId,
          set: { automatic: false, updatedAt: new Date() },
        })
      return ids.length
    },
  }
}
