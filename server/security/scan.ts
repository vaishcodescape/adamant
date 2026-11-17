import { and, eq, sql } from 'drizzle-orm'
import { repositories, securityFindings, type Db } from '../db/client.ts'
import { readRepoLockfile } from './lockfiles.ts'
import { queryOsv, type OsvQueryResult, type VulnerabilitySeverity } from './osv.ts'

/** Lockfiles from untrusted repositories are parsed in the worker, so cap what it will load. */
const MAX_LOCKFILE_CHARS = 20 * 1024 * 1024

export interface SecurityFinding {
  id: string
  repositoryId: string
  packageName: string
  installedVersion: string
  advisoryId: string
  cveAliases: string[]
  severity: VulnerabilitySeverity
  fixedVersion: string | null
  summary: string
  status: 'open' | 'fixing' | 'fixed' | 'ignored'
  runId: string | null
  scannedSha: string
  firstSeenAt: Date
  lastSeenAt: Date
  createdAt: Date
  updatedAt: Date
}

export interface SecurityStore {
  findFinding(
    repositoryId: string,
    packageName: string,
    advisoryId: string,
  ): Promise<SecurityFinding | null>

  upsertFinding(input: {
    repositoryId: string
    packageName: string
    installedVersion: string
    advisoryId: string
    cveAliases: readonly string[]
    severity: VulnerabilitySeverity
    fixedVersion: string | null
    summary: string
    scannedSha: string
  }): Promise<{ created: boolean; updated: boolean }>

  listActiveFindings(repositoryId: string): Promise<SecurityFinding[]>

  markFindingFixed(findingId: string): Promise<void>
}

export function createPostgresSecurityStore(db: Db): SecurityStore {
  return {
    async findFinding(repositoryId, packageName, advisoryId) {
      const [row] = await db
        .select()
        .from(securityFindings)
        .where(
          and(
            eq(securityFindings.repositoryId, repositoryId),
            eq(securityFindings.packageName, packageName),
            eq(securityFindings.advisoryId, advisoryId),
          ),
        )
        .limit(1)
      return (row as SecurityFinding | undefined) ?? null
    },

    async upsertFinding(input) {
      const now = new Date()
      const existing = await this.findFinding(
        input.repositoryId,
        input.packageName,
        input.advisoryId,
      )

      if (!existing) {
        await db.insert(securityFindings).values({
          repositoryId: input.repositoryId,
          packageName: input.packageName,
          installedVersion: input.installedVersion,
          advisoryId: input.advisoryId,
          cveAliases: [...input.cveAliases],
          severity: input.severity,
          fixedVersion: input.fixedVersion,
          summary: input.summary,
          status: 'open',
          scannedSha: input.scannedSha,
          firstSeenAt: now,
          lastSeenAt: now,
          createdAt: now,
          updatedAt: now,
        })
        return { created: true, updated: false }
      }

      const isReopened = existing.status === 'fixed'
      const hasChanged =
        existing.scannedSha !== input.scannedSha ||
        existing.installedVersion !== input.installedVersion ||
        existing.fixedVersion !== input.fixedVersion ||
        isReopened

      if (hasChanged) {
        await db
          .update(securityFindings)
          .set({
            installedVersion: input.installedVersion,
            fixedVersion: input.fixedVersion,
            severity: input.severity,
            summary: input.summary,
            scannedSha: input.scannedSha,
            lastSeenAt: now,
            updatedAt: now,
            ...(isReopened ? { status: 'open' } : {}),
          })
          .where(eq(securityFindings.id, existing.id))
        return { created: false, updated: true }
      }

      return { created: false, updated: false }
    },

    async listActiveFindings(repositoryId) {
      const rows = await db
        .select()
        .from(securityFindings)
        .where(
          and(
            eq(securityFindings.repositoryId, repositoryId),
            sql`${securityFindings.status} in ('open', 'fixing')`,
          ),
        )
      return rows as SecurityFinding[]
    },

    async markFindingFixed(findingId) {
      await db
        .update(securityFindings)
        .set({ status: 'fixed', updatedAt: new Date() })
        .where(eq(securityFindings.id, findingId))
    },
  }
}

export interface MemorySecurityStore extends SecurityStore {
  readonly findings: Map<string, SecurityFinding>
}

export function createMemorySecurityStore(): MemorySecurityStore {
  const findings = new Map<string, SecurityFinding>()
  let idCounter = 0

  const store: MemorySecurityStore = {
    findings,
    async findFinding(repositoryId, packageName, advisoryId) {
      const key = `${repositoryId}#${packageName}#${advisoryId}`
      return findings.get(key) ?? null
    },

    async upsertFinding(input) {
      const key = `${input.repositoryId}#${input.packageName}#${input.advisoryId}`
      const existing = findings.get(key)
      const now = new Date()

      if (!existing) {
        const id = `finding-${++idCounter}`
        const finding: SecurityFinding = {
          id,
          repositoryId: input.repositoryId,
          packageName: input.packageName,
          installedVersion: input.installedVersion,
          advisoryId: input.advisoryId,
          cveAliases: [...input.cveAliases],
          severity: input.severity,
          fixedVersion: input.fixedVersion,
          summary: input.summary,
          status: 'open',
          runId: null,
          scannedSha: input.scannedSha,
          firstSeenAt: now,
          lastSeenAt: now,
          createdAt: now,
          updatedAt: now,
        }
        findings.set(key, finding)
        return { created: true, updated: false }
      }

      const isReopened = existing.status === 'fixed'
      const hasChanged =
        existing.scannedSha !== input.scannedSha ||
        existing.installedVersion !== input.installedVersion ||
        existing.fixedVersion !== input.fixedVersion ||
        isReopened

      if (hasChanged) {
        Object.assign(existing, {
          installedVersion: input.installedVersion,
          fixedVersion: input.fixedVersion,
          severity: input.severity,
          summary: input.summary,
          scannedSha: input.scannedSha,
          lastSeenAt: now,
          updatedAt: now,
          ...(isReopened ? { status: 'open' } : {}),
        })
        return { created: false, updated: true }
      }

      return { created: false, updated: false }
    },

    async listActiveFindings(repositoryId) {
      return [...findings.values()].filter(
        (f) => f.repositoryId === repositoryId && (f.status === 'open' || f.status === 'fixing'),
      )
    },

    async markFindingFixed(findingId) {
      for (const finding of findings.values()) {
        if (finding.id === findingId) {
          finding.status = 'fixed'
          finding.updatedAt = new Date()
        }
      }
    },
  }

  return store
}

export interface ScanRepositoryInput {
  readonly repositoryId: string
  readonly installationId: string
  readonly owner: string
  readonly name: string
  readonly defaultBranch: string
  readonly headSha?: string
}

export interface SecurityScanResult {
  readonly status: 'complete' | 'incomplete' | 'skipped'
  readonly reason?: string | undefined
  readonly error?: string | undefined
  readonly scannedSha?: string | undefined
  readonly newFindings: number
  readonly updatedFindings: number
  readonly fixedFindings: number
}

export interface ScanDependencies {
  readonly store: SecurityStore
  readonly github: {
    branchHead(input: {
      installationId: string
      owner: string
      name: string
      branch: string
    }): Promise<string | null>
    getFileContents?(input: {
      installationId: string
      owner: string
      name: string
      path: string
      ref?: string
    }): Promise<string | null>
  }
  readonly queryOsv?: typeof queryOsv
}

/**
 * Scans a repository at its default branch head for dependency vulnerabilities.
 * Idempotent: Scanning the same commit twice changes nothing in the database.
 */
export async function scanRepository(
  input: ScanRepositoryInput,
  deps: ScanDependencies,
): Promise<SecurityScanResult> {
  const queryFn = deps.queryOsv ?? queryOsv

  const headSha =
    input.headSha ??
    (await deps.github.branchHead({
      installationId: input.installationId,
      owner: input.owner,
      name: input.name,
      branch: input.defaultBranch,
    }))

  if (!headSha) {
    return {
      status: 'skipped',
      reason: 'no_head',
      newFindings: 0,
      updatedFindings: 0,
      fixedFindings: 0,
    }
  }

  const getFileContents = deps.github.getFileContents
  if (!getFileContents) {
    return {
      status: 'skipped',
      reason: 'no_contents_api',
      newFindings: 0,
      updatedFindings: 0,
      fixedFindings: 0,
    }
  }

  let manifest: Awaited<ReturnType<typeof readRepoLockfile>>
  try {
    manifest = await readRepoLockfile(async (path) => {
      const text = await getFileContents({
        installationId: input.installationId,
        owner: input.owner,
        name: input.name,
        path,
        ref: headSha,
      })
      if (text !== null && text.length > MAX_LOCKFILE_CHARS) {
        throw new Error(`${path} is larger than ${MAX_LOCKFILE_CHARS} characters`)
      }
      return text
    })
  } catch (error) {
    // An unparseable or oversized lockfile is the repository's problem, not a reason to fail the job.
    return {
      status: 'incomplete',
      error: `Lockfile could not be read: ${error instanceof Error ? error.message : String(error)}`,
      scannedSha: headSha,
      newFindings: 0,
      updatedFindings: 0,
      fixedFindings: 0,
    }
  }

  if (!manifest) {
    return {
      status: 'skipped',
      reason: 'no_lockfile',
      scannedSha: headSha,
      newFindings: 0,
      updatedFindings: 0,
      fixedFindings: 0,
    }
  }

  const osvResult: OsvQueryResult = await queryFn(manifest.packages)
  if (osvResult.status === 'incomplete') {
    return {
      status: 'incomplete',
      error: osvResult.error,
      scannedSha: headSha,
      newFindings: 0,
      updatedFindings: 0,
      fixedFindings: 0,
    }
  }

  let newFindings = 0
  let updatedFindings = 0
  const activeAdvisoryKeys = new Set<string>()

  for (const finding of osvResult.findings) {
    const key = `${finding.packageName}#${finding.advisoryId}`
    activeAdvisoryKeys.add(key)

    const res = await deps.store.upsertFinding({
      repositoryId: input.repositoryId,
      packageName: finding.packageName,
      installedVersion: finding.installedVersion,
      advisoryId: finding.advisoryId,
      cveAliases: finding.cveAliases,
      severity: finding.severity,
      fixedVersion: finding.fixedVersion,
      summary: finding.summary,
      scannedSha: headSha,
    })

    if (res.created) newFindings += 1
    if (res.updated) updatedFindings += 1
  }

  let fixedFindings = 0
  const activeFindings = await deps.store.listActiveFindings(input.repositoryId)

  for (const old of activeFindings) {
    const key = `${old.packageName}#${old.advisoryId}`
    if (!activeAdvisoryKeys.has(key)) {
      await deps.store.markFindingFixed(old.id)
      fixedFindings += 1
    }
  }

  return {
    status: 'complete',
    scannedSha: headSha,
    newFindings,
    updatedFindings,
    fixedFindings,
  }
}

/**
 * Worker step for the `security_scan` background job.
 */
export async function securityScanStep(
  payload: unknown,
  helpers: { logger: { info: (message: string, meta?: Record<string, unknown>) => void } },
  deps: {
    db: Db
    github: ScanDependencies['github']
    store?: SecurityStore
  },
): Promise<void> {
  const store = deps.store ?? createPostgresSecurityStore(deps.db)
  const jobPayload = (payload ?? {}) as { repositoryId?: string }

  if (jobPayload.repositoryId) {
    const [repo] = await deps.db
      .select()
      .from(repositories)
      .where(eq(repositories.id, jobPayload.repositoryId))
      .limit(1)

    if (repo && repo.defaultBranch) {
      const result = await scanRepository(
        {
          repositoryId: repo.id,
          installationId: repo.installationId,
          owner: repo.owner,
          name: repo.name,
          defaultBranch: repo.defaultBranch,
        },
        { store, github: deps.github },
      )
      helpers.logger.info('security scan completed for repository', {
        repositoryId: repo.id,
        result,
      })
    }
    return
  }

  const allRepos = await deps.db.select().from(repositories)
  for (const repo of allRepos) {
    if (!repo.defaultBranch) continue
    // One repository failing must not stop the rest from being scanned.
    try {
      const result = await scanRepository(
        {
          repositoryId: repo.id,
          installationId: repo.installationId,
          owner: repo.owner,
          name: repo.name,
          defaultBranch: repo.defaultBranch,
        },
        { store, github: deps.github },
      )
      helpers.logger.info('security scan completed for repository', {
        repositoryId: repo.id,
        result,
      })
    } catch (error) {
      helpers.logger.info('security scan failed for repository', {
        repositoryId: repo.id,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
}
