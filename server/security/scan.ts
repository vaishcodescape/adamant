import { and, eq, sql } from 'drizzle-orm'
import { githubInstallations, repositories, securityFindings, type Db } from '../db/client.ts'
import { mapLimit } from '../shared/concurrency.ts'
import { rankSourcePaths, scanSourceCode, shouldSkipPath } from './code-scan.ts'
import { markRepositoryScan } from './scan-status.ts'
import { readRepoLockfile } from './lockfiles.ts'
import { queryOsv, type OsvQueryResult, type VulnerabilitySeverity } from './osv.ts'
/** Lockfiles from untrusted repositories are parsed in the worker, so cap what it will load. */
const MAX_LOCKFILE_CHARS = 20 * 1024 * 1024
/** Maximum number of source files fetched per code scan. */
const MAX_CODE_SCAN_FILES = 100

/**
 * A heal that ended without a merge no longer holds its finding. One that had been reproduced
 * goes back to that; the rest go back to open so Fix can be offered again.
 */
export async function reopenFindingsForDeadRun(
  db: Pick<Db, 'update'>,
  runId: string,
  now = new Date(),
): Promise<void> {
  await db
    .update(securityFindings)
    .set({ status: 'reproduced', runId: null, updatedAt: now })
    .where(
      and(
        eq(securityFindings.runId, runId),
        eq(securityFindings.status, 'fixing'),
        eq(securityFindings.reproduced, true),
      ),
    )
  await db
    .update(securityFindings)
    .set({ status: 'open', runId: null, updatedAt: now })
    .where(
      and(
        eq(securityFindings.runId, runId),
        eq(securityFindings.status, 'fixing'),
        eq(securityFindings.reproduced, false),
      ),
    )
}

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
  status: 'open' | 'fixing' | 'fixed' | 'ignored' | 'scanner_error' | 'reproduced'
  runId: string | null
  scannedSha: string
  firstSeenAt: Date
  lastSeenAt: Date
  createdAt: Date
  updatedAt: Date
  // M3-2: Code vulnerability fields
  cweId?: string | null
  reproduced?: boolean
  oracleStatus?: 'pending' | 'passed' | 'failed' | 'inconclusive' | null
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

  /**
   * Finds a code-scanner finding by its CWE ID, affected file, and line number.
   * Returns null if not found.
   */
  findCodeFinding(
    repositoryId: string,
    cweId: string,
    affectedFile: string,
    affectedLine: number | undefined,
  ): Promise<SecurityFinding | null>

  /**
   * Creates or updates a code-scanner finding using the synthetic advisory ID
   * `CWE-22:<repo-relative-file>:<line>`. Keeps `advisory_id NOT NULL`.
   */
  upsertCodeFinding(input: {
    repositoryId: string
    cweId: string
    affectedFile: string
    affectedLine: number | undefined
    severity: VulnerabilitySeverity
    scannedSha: string
  }): Promise<{ created: boolean; updated: boolean; findingId: string }>

  /**
   * Sets the status of a code-finding to either 'open' or 'reproduced'.
   * Synchronizes the `reproduced` boolean flag (`true` for 'reproduced', `false` for 'open').
   * Only allows valid transitions:
   *   - 'open' -> 'reproduced'
   *   - 'fixing' -> 'reproduced'
   *   - 'reproduced' -> 'open'
   *   - 'fixing' -> 'open'
   * Rejects transitions on OSV findings (where cweId is absent) or findings with
   * terminal/unrelated statuses (e.g. 'fixed', 'ignored', 'scanner_error').
   * Safely no-ops if `findingId` does not exist or transition is invalid.
   */
  markFindingStatus(findingId: string, status: 'open' | 'reproduced'): Promise<void>

  /**
   * Transitions a finding to `reproduced` status and sets `reproduced = true`.
   * Preserved for backward compatibility; delegates to markFindingStatus(findingId, 'reproduced').
   */
  markFindingReproduced(findingId: string): Promise<void>

  /**
   * Sets the runtime oracle evaluation status ('pending', 'passed', 'failed', 'inconclusive').
   */
  markFindingOracleStatus(
    findingId: string,
    status: 'pending' | 'passed' | 'failed' | 'inconclusive',
  ): Promise<void>
}

/**
 * Builds the synthetic advisory ID for a code finding.
 * Format: `CWE-22:<repo-relative-file>:<line>` or `CWE-22:<file>` when line is unknown.
 * Satisfies the `advisory_id NOT NULL` constraint without requiring an OSV advisory.
 */
function buildSyntheticAdvisoryId(
  cweId: string,
  affectedFile: string,
  affectedLine: number | undefined,
): string {
  return affectedLine !== undefined
    ? `${cweId}:${affectedFile}:${affectedLine}`
    : `${cweId}:${affectedFile}`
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
      const aliasesChanged =
        JSON.stringify(existing.cveAliases) !== JSON.stringify(input.cveAliases)
      const hasChanged =
        existing.scannedSha !== input.scannedSha ||
        existing.installedVersion !== input.installedVersion ||
        existing.fixedVersion !== input.fixedVersion ||
        existing.severity !== input.severity ||
        existing.summary !== input.summary ||
        aliasesChanged ||
        isReopened

      if (hasChanged) {
        await db
          .update(securityFindings)
          .set({
            installedVersion: input.installedVersion,
            fixedVersion: input.fixedVersion,
            severity: input.severity,
            summary: input.summary,
            cveAliases: [...input.cveAliases],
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
            sql`${securityFindings.status} in ('open', 'fixing', 'reproduced')`,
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

    async findCodeFinding(repositoryId, cweId, affectedFile, affectedLine) {
      const advisoryId = buildSyntheticAdvisoryId(cweId, affectedFile, affectedLine)
      return this.findFinding(repositoryId, affectedFile, advisoryId)
    },

    async upsertCodeFinding(input) {
      const advisoryId = buildSyntheticAdvisoryId(
        input.cweId,
        input.affectedFile,
        input.affectedLine,
      )
      const now = new Date()
      const existing = await this.findFinding(input.repositoryId, input.affectedFile, advisoryId)

      if (!existing) {
        const [row] = await db
          .insert(securityFindings)
          .values({
            repositoryId: input.repositoryId,
            packageName: input.affectedFile,
            installedVersion: 'n/a',
            advisoryId,
            cweId: input.cweId,
            cveAliases: [],
            severity: input.severity,
            fixedVersion: null,
            summary: `CWE-22 path traversal in ${input.affectedFile}${input.affectedLine !== undefined ? ` at line ${input.affectedLine}` : ''}`,
            status: 'open',
            scannedSha: input.scannedSha,
            firstSeenAt: now,
            lastSeenAt: now,
            createdAt: now,
            updatedAt: now,
          })
          .returning({ id: securityFindings.id })
        return { created: true, updated: false, findingId: row?.id ?? '' }
      }

      const hasChanged = existing.scannedSha !== input.scannedSha || existing.status === 'fixed'
      if (hasChanged) {
        await db
          .update(securityFindings)
          .set({
            cweId: input.cweId,
            scannedSha: input.scannedSha,
            lastSeenAt: now,
            updatedAt: now,
            ...(existing.status === 'fixed' ? { status: 'open', reproduced: false } : {}),
          })
          .where(eq(securityFindings.id, existing.id))
        return { created: false, updated: true, findingId: existing.id }
      }

      return { created: false, updated: false, findingId: existing.id }
    },

    async markFindingStatus(findingId, status) {
      const allowedStatusSql =
        status === 'reproduced'
          ? sql`${securityFindings.status} in ('open', 'fixing')`
          : sql`${securityFindings.status} in ('reproduced', 'fixing')`

      await db
        .update(securityFindings)
        .set({
          status,
          reproduced: status === 'reproduced',
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(securityFindings.id, findingId),
            sql`${securityFindings.cweId} is not null`,
            allowedStatusSql,
          ),
        )
    },

    async markFindingReproduced(findingId) {
      await this.markFindingStatus(findingId, 'reproduced')
    },

    async markFindingOracleStatus(findingId, status) {
      await db
        .update(securityFindings)
        .set({
          oracleStatus: status,
          updatedAt: new Date(),
        })
        .where(and(eq(securityFindings.id, findingId), sql`${securityFindings.cweId} is not null`))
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
      const aliasesChanged =
        JSON.stringify(existing.cveAliases) !== JSON.stringify(input.cveAliases)
      const hasChanged =
        existing.scannedSha !== input.scannedSha ||
        existing.installedVersion !== input.installedVersion ||
        existing.fixedVersion !== input.fixedVersion ||
        existing.severity !== input.severity ||
        existing.summary !== input.summary ||
        aliasesChanged ||
        isReopened

      if (hasChanged) {
        Object.assign(existing, {
          installedVersion: input.installedVersion,
          fixedVersion: input.fixedVersion,
          severity: input.severity,
          summary: input.summary,
          cveAliases: [...input.cveAliases],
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
        (f) =>
          f.repositoryId === repositoryId &&
          (f.status === 'open' || f.status === 'fixing' || f.status === 'reproduced'),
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

    async findCodeFinding(repositoryId, cweId, affectedFile, affectedLine) {
      const advisoryId =
        affectedLine !== undefined
          ? `${cweId}:${affectedFile}:${affectedLine}`
          : `${cweId}:${affectedFile}`
      return this.findFinding(repositoryId, affectedFile, advisoryId)
    },

    async upsertCodeFinding(input) {
      const advisoryId =
        input.affectedLine !== undefined
          ? `${input.cweId}:${input.affectedFile}:${input.affectedLine}`
          : `${input.cweId}:${input.affectedFile}`
      const now = new Date()
      const existing = await this.findFinding(input.repositoryId, input.affectedFile, advisoryId)
      const key = `${input.repositoryId}#${input.affectedFile}#${advisoryId}`

      if (!existing) {
        const id = `finding-${++idCounter}`
        const lineInfo = input.affectedLine !== undefined ? ` at line ${input.affectedLine}` : ''
        const finding: SecurityFinding = {
          id,
          repositoryId: input.repositoryId,
          packageName: input.affectedFile,
          installedVersion: 'n/a',
          advisoryId,
          cveAliases: [],
          severity: input.severity,
          fixedVersion: null,
          summary: `CWE-22 path traversal in ${input.affectedFile}${lineInfo}`,
          status: 'open',
          runId: null,
          scannedSha: input.scannedSha,
          firstSeenAt: now,
          lastSeenAt: now,
          createdAt: now,
          updatedAt: now,
          cweId: input.cweId,
          reproduced: false,
          oracleStatus: null,
        }
        findings.set(key, finding)
        return { created: true, updated: false, findingId: id }
      }

      const hasChanged = existing.scannedSha !== input.scannedSha || existing.status === 'fixed'
      if (hasChanged) {
        Object.assign(existing, {
          cweId: input.cweId,
          scannedSha: input.scannedSha,
          lastSeenAt: now,
          updatedAt: now,
          ...(existing.status === 'fixed' ? { status: 'open', reproduced: false } : {}),
        })
        return { created: false, updated: true, findingId: existing.id }
      }

      return { created: false, updated: false, findingId: existing.id }
    },

    async markFindingStatus(findingId, status) {
      const allowedStatuses =
        status === 'reproduced' ? ['open', 'fixing'] : ['reproduced', 'fixing']

      for (const finding of findings.values()) {
        if (
          finding.id === findingId &&
          typeof finding.cweId === 'string' &&
          finding.cweId.length > 0 &&
          allowedStatuses.includes(finding.status)
        ) {
          finding.status = status
          finding.reproduced = status === 'reproduced'
          finding.updatedAt = new Date()
        }
      }
    },

    async markFindingReproduced(findingId) {
      await this.markFindingStatus(findingId, 'reproduced')
    },

    async markFindingOracleStatus(findingId, status) {
      for (const finding of findings.values()) {
        if (
          finding.id === findingId &&
          typeof finding.cweId === 'string' &&
          finding.cweId.length > 0
        ) {
          finding.oracleStatus = status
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
  readonly codeScanStatus?:
    'complete' | 'incomplete' | 'scanner_error' | 'skipped' | 'disabled' | 'missing' | undefined
}

export interface CodeScanAdapter {
  listFiles(input: {
    installationId: string
    owner: string
    name: string
    ref: string
  }): Promise<string[]>
  getFileContents(input: {
    installationId: string
    owner: string
    name: string
    path: string
    ref: string
  }): Promise<string | null>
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
    listFiles?(input: {
      installationId: string
      owner: string
      name: string
      ref: string
    }): Promise<string[]>
  }
  readonly queryOsv?: typeof queryOsv | undefined
  readonly codeScan?: CodeScanAdapter | 'disabled' | undefined
  readonly disableCodeScan?: boolean | undefined
  readonly requireCodeScan?: boolean | undefined
  /** Writes the repository's scan row. Absent in tests that only check findings. */
  readonly scans?:
    | {
        mark(update: {
          repositoryId: string
          status: 'queued' | 'running' | 'complete' | 'incomplete' | 'skipped'
          scannedSha?: string | null
          error?: string | null
        }): Promise<void>
      }
    | undefined
  readonly logger?:
    | {
        debug?(message: string, meta?: Record<string, unknown>): void
        info?(message: string, meta?: Record<string, unknown>): void
        warn?(message: string, meta?: Record<string, unknown>): void
        error?(message: string, meta?: Record<string, unknown>): void
      }
    | undefined
}

/**
 * Creates a codeScan adapter from a GitHub client that implements listFiles and getFileContents.
 */
export function createGitHubCodeScan(github: {
  listFiles?(input: {
    installationId: string
    owner: string
    name: string
    ref: string
  }): Promise<string[]>
  getFileContents?(input: {
    installationId: string
    owner: string
    name: string
    path: string
    ref?: string
  }): Promise<string | null>
}): CodeScanAdapter | undefined {
  const listFiles = github.listFiles
  const getFileContents = github.getFileContents
  if (!listFiles || !getFileContents) return undefined
  return {
    listFiles: (input) => listFiles(input),
    getFileContents: (input) => getFileContents(input),
  }
}

interface CodePassResult {
  readonly newFindings: number
  readonly updatedFindings: number
  readonly status: 'complete' | 'incomplete'
  readonly reason?: string
  readonly error?: string
  readonly codeScanStatus:
    'complete' | 'incomplete' | 'scanner_error' | 'skipped' | 'disabled' | 'missing'
}

/** CWE-22 pass. Independent of the lockfile, so a scan can start it immediately. */
async function scanCodePass(
  input: ScanRepositoryInput,
  deps: ScanDependencies,
  headSha: string,
): Promise<CodePassResult> {
  const isCodeScanDisabled = deps.disableCodeScan === true || deps.codeScan === 'disabled'
  if (isCodeScanDisabled) {
    deps.logger?.info?.('CWE-22 code scanning is intentionally disabled', {
      repositoryId: input.repositoryId,
    })
    return { newFindings: 0, updatedFindings: 0, status: 'complete', codeScanStatus: 'disabled' }
  }
  if (!deps.codeScan) {
    if (deps.requireCodeScan) {
      deps.logger?.warn?.('Required codeScan dependency was not provided; scan marked incomplete', {
        repositoryId: input.repositoryId,
      })
      return {
        newFindings: 0,
        updatedFindings: 0,
        status: 'incomplete',
        reason: 'code_scan_missing',
        codeScanStatus: 'missing',
      }
    }
    deps.logger?.debug?.('codeScan dependency unavailable; skipping CWE-22 scan', {
      repositoryId: input.repositoryId,
    })
    return { newFindings: 0, updatedFindings: 0, status: 'complete', codeScanStatus: 'skipped' }
  }
  const codeScan = deps.codeScan
  try {
    const allFiles = await codeScan.listFiles({
      installationId: input.installationId,
      owner: input.owner,
      name: input.name,
      ref: headSha,
    })
    const eligibleFiles = allFiles.filter((file) => !shouldSkipPath(file))
    const hasCapSkips = eligibleFiles.length > MAX_CODE_SCAN_FILES
    const filesToScan = rankSourcePaths(eligibleFiles).slice(0, MAX_CODE_SCAN_FILES)
    const codeScanResult = await scanSourceCode({
      filePaths: filesToScan,
      getFileContents: (file) =>
        codeScan.getFileContents({
          installationId: input.installationId,
          owner: input.owner,
          name: input.name,
          path: file,
          ref: headSha,
        }),
    })
    if (codeScanResult.status === 'scanner_error') {
      deps.logger?.error?.('CWE-22 code scanner error', {
        repositoryId: input.repositoryId,
        reason: codeScanResult.reason,
      })
      return {
        newFindings: 0,
        updatedFindings: 0,
        status: 'incomplete',
        error: `CWE-22 scan error: ${codeScanResult.reason ?? 'Unknown scanner error'}`,
        codeScanStatus: 'scanner_error',
      }
    }
    let newFindings = 0
    let updatedFindings = 0
    const high = codeScanResult.findings.filter((finding) => {
      if (finding.confidence === 'high') return true
      deps.logger?.debug?.('medium-confidence CWE-22 finding discovered (not stored)', {
        repositoryId: input.repositoryId,
        file: finding.file,
        line: finding.line,
        confidence: finding.confidence,
        description: finding.description,
      })
      return false
    })
    const stored = await mapLimit(high, 8, async (finding) => {
      const res = await deps.store.upsertCodeFinding({
        repositoryId: input.repositoryId,
        cweId: finding.cweId,
        affectedFile: finding.file,
        affectedLine: finding.line,
        severity: 'high',
        scannedSha: headSha,
      })
      const key =
        finding.line !== undefined
          ? `${finding.cweId}:${finding.file}:${String(finding.line)}`
          : `${finding.cweId}:${finding.file}`
      return { res, key }
    })
    const seen = new Set<string>()
    for (const row of stored) {
      if (row.res.created) newFindings += 1
      if (row.res.updated) updatedFindings += 1
      seen.add(row.key)
    }
    if (!(hasCapSkips || codeScanResult.status === 'incomplete')) {
      const active = await deps.store.listActiveFindings(input.repositoryId)
      const stale = active.filter(
        (old) =>
          old.status !== 'fixing' &&
          (Boolean(old.cweId) || old.advisoryId.startsWith('CWE-')) &&
          !seen.has(old.advisoryId),
      )
      await mapLimit(stale, 8, (old) => deps.store.markFindingFixed(old.id))
    }
    if (hasCapSkips || codeScanResult.status === 'incomplete') {
      return {
        newFindings,
        updatedFindings,
        status: 'incomplete',
        reason: codeScanResult.reason ?? 'Some source files were skipped or beyond the file limit.',
        codeScanStatus: 'incomplete',
      }
    }
    return { newFindings, updatedFindings, status: 'complete', codeScanStatus: 'complete' }
  } catch (codeScanError) {
    const message = codeScanError instanceof Error ? codeScanError.message : String(codeScanError)
    deps.logger?.error?.('CWE-22 code scanning failed', {
      repositoryId: input.repositoryId,
      error: message,
    })
    return {
      newFindings: 0,
      updatedFindings: 0,
      status: 'incomplete',
      error: `CWE-22 code scan failed: ${message}`,
      codeScanStatus: 'scanner_error',
    }
  }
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

  const finish = async (result: SecurityScanResult): Promise<SecurityScanResult> => {
    await deps.scans?.mark({
      repositoryId: input.repositoryId,
      status: result.status,
      ...(result.scannedSha === undefined ? {} : { scannedSha: result.scannedSha }),
      error: result.error ?? result.reason ?? null,
    })
    return result
  }

  let headSha: string | null | undefined = input.headSha
  if (headSha === undefined) {
    try {
      headSha = await deps.github.branchHead({
        installationId: input.installationId,
        owner: input.owner,
        name: input.name,
        branch: input.defaultBranch,
      })
    } catch (error) {
      if (!repositoryAccessGone(error)) throw error
      return finish({
        status: 'skipped',
        reason: 'repository_unavailable',
        newFindings: 0,
        updatedFindings: 0,
        fixedFindings: 0,
      })
    }
  }

  if (!headSha) {
    return finish({
      status: 'skipped',
      reason: 'no_head',
      newFindings: 0,
      updatedFindings: 0,
      fixedFindings: 0,
    })
  }

  const getFileContents = deps.github.getFileContents
  if (!getFileContents) {
    return finish({
      status: 'skipped',
      reason: 'no_contents_api',
      newFindings: 0,
      updatedFindings: 0,
      fixedFindings: 0,
    })
  }

  await deps.scans?.mark({
    repositoryId: input.repositoryId,
    status: 'running',
    scannedSha: headSha,
    error: null,
  })
  // The source pass does not need the lockfile or OSV, so it runs beside them.
  const codePromise = scanCodePass(input, deps, headSha)

  let manifest: Awaited<ReturnType<typeof readRepoLockfile>> | undefined
  let lockError: string | undefined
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
    // The source pass still runs; it does not need the lockfile.
    lockError = `Lockfile could not be read: ${error instanceof Error ? error.message : String(error)}`
  }

  let dependencyError = lockError
  let dependencyReason: string | undefined
  let newFindings = 0
  let updatedFindings = 0
  let fixedFindings = 0
  if (!lockError && !manifest) dependencyReason = 'no_lockfile'
  if (!lockError && manifest) {
    const osvResult: OsvQueryResult = await queryFn(manifest.packages)
    if (osvResult.status === 'incomplete') {
      dependencyError = osvResult.error
    } else {
      const activeAdvisoryKeys = new Set(
        osvResult.findings.map((finding) => `${finding.packageName}#${finding.advisoryId}`),
      )
      const saved = await mapLimit(osvResult.findings, 8, (finding) =>
        deps.store.upsertFinding({
          repositoryId: input.repositoryId,
          packageName: finding.packageName,
          installedVersion: finding.installedVersion,
          advisoryId: finding.advisoryId,
          cveAliases: finding.cveAliases,
          severity: finding.severity,
          fixedVersion: finding.fixedVersion,
          summary: finding.summary,
          scannedSha: headSha,
        }),
      )
      for (const res of saved) {
        if (res.created) newFindings += 1
        if (res.updated) updatedFindings += 1
      }

      const activeFindings = await deps.store.listActiveFindings(input.repositoryId)
      const stale = activeFindings.filter((old) => {
        if (old.cweId || old.advisoryId.startsWith('CWE-')) return false
        return !activeAdvisoryKeys.has(`${old.packageName}#${old.advisoryId}`)
      })
      await mapLimit(stale, 8, (old) => deps.store.markFindingFixed(old.id))
      fixedFindings += stale.length
    }
  }

  const code = await codePromise
  newFindings += code.newFindings
  updatedFindings += code.updatedFindings
  const scanStatus = dependencyError || code.status === 'incomplete' ? 'incomplete' : 'complete'
  const scanReason = code.reason ?? dependencyReason
  const scanError = dependencyError ?? code.error
  return finish({
    status: scanStatus,
    codeScanStatus: code.codeScanStatus,
    ...(scanReason ? { reason: scanReason } : {}),
    ...(scanError ? { error: scanError } : {}),
    scannedSha: headSha,
    newFindings,
    updatedFindings,
    fixedFindings,
  })
}

/**
 * GitHub answers 404 when this installation can no longer see the repository.
 * The row is kept on purpose after `installation_repositories.removed`, so that
 * 404 is a skipped scan, not a failure repeated on every security_scan run.
 */
function repositoryAccessGone(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'status' in error && error.status === 404
}

interface ScanTarget {
  readonly id: string
  readonly installationId: string
  readonly owner: string
  readonly name: string
  readonly defaultBranch: string
}

/**
 * The repository row stores our installation id. GitHub's API needs the numeric
 * installation id; the row id 404s on token mint and fails every scan.
 */
async function loadScanTargets(db: Db, repositoryId: string | undefined): Promise<ScanTarget[]> {
  const selected = {
    id: repositories.id,
    githubInstallationId: githubInstallations.githubInstallationId,
    owner: repositories.owner,
    name: repositories.name,
    defaultBranch: repositories.defaultBranch,
  }
  const joined = db
    .select(selected)
    .from(repositories)
    .innerJoin(githubInstallations, eq(githubInstallations.id, repositories.installationId))
  const rows =
    repositoryId === undefined
      ? await joined
      : await joined.where(eq(repositories.id, repositoryId)).limit(1)
  return rows.map((row) => ({
    id: row.id,
    installationId: String(row.githubInstallationId),
    owner: row.owner,
    name: row.name,
    defaultBranch: row.defaultBranch,
  }))
}

/**
 * Worker step for the `security_scan` background job.
 */
export async function securityScanStep(
  payload: unknown,
  helpers: {
    logger: {
      info: (message: string, meta?: Record<string, unknown>) => void
      debug?: (message: string, meta?: Record<string, unknown>) => void
      warn?: (message: string, meta?: Record<string, unknown>) => void
      error?: (message: string, meta?: Record<string, unknown>) => void
    }
  },
  deps: {
    db: Db
    github: ScanDependencies['github']
    store?: SecurityStore
    codeScan?: ScanDependencies['codeScan']
    disableCodeScan?: boolean
  },
): Promise<void> {
  const store = deps.store ?? createPostgresSecurityStore(deps.db)
  const jobPayload = (payload ?? {}) as { repositoryId?: string }

  const isCodeScanDisabled = deps.disableCodeScan === true || deps.codeScan === 'disabled'

  const listFiles = deps.github.listFiles
  const getFileContents = deps.github.getFileContents
  const codeScan = isCodeScanDisabled
    ? 'disabled'
    : (deps.codeScan ??
      (listFiles && getFileContents
        ? {
            listFiles: (input: {
              installationId: string
              owner: string
              name: string
              ref: string
            }) => listFiles(input),
            getFileContents: (input: {
              installationId: string
              owner: string
              name: string
              path: string
              ref: string
            }) => getFileContents(input),
          }
        : undefined))

  if (!codeScan && !isCodeScanDisabled) {
    helpers.logger.warn?.(
      'security scan: codeScan dependency unavailable in production; scan will be marked incomplete',
      { repositoryId: jobPayload.repositoryId },
    )
  }

  const scanDeps: ScanDependencies = {
    store,
    github: deps.github,
    codeScan,
    requireCodeScan: !isCodeScanDisabled,
    logger: helpers.logger,
    scans: {
      mark: (update) => markRepositoryScan(deps.db, update),
    },
  }

  const targets = await loadScanTargets(deps.db, jobPayload.repositoryId)
  const scanOne = async (repo: ScanTarget, rethrow: boolean): Promise<void> => {
    try {
      const result = await scanRepository(
        {
          repositoryId: repo.id,
          installationId: repo.installationId,
          owner: repo.owner,
          name: repo.name,
          defaultBranch: repo.defaultBranch,
        },
        scanDeps,
      )
      helpers.logger.info('security scan completed for repository', {
        repositoryId: repo.id,
        result,
      })
    } catch (error) {
      await markRepositoryScan(deps.db, {
        repositoryId: repo.id,
        status: 'incomplete',
        error: error instanceof Error ? error.message : String(error),
      }).catch(() => undefined)
      if (rethrow) throw error
      // One repository failing must not stop the rest from being scanned.
      helpers.logger.info('security scan failed for repository', {
        repositoryId: repo.id,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  if (jobPayload.repositoryId) {
    const repo = targets[0]
    if (!repo) return
    if (!repo.defaultBranch) {
      await markRepositoryScan(deps.db, {
        repositoryId: repo.id,
        status: 'skipped',
        error: 'no_head',
      })
      return
    }
    await scanOne(repo, true)
    return
  }

  for (const repo of targets) {
    if (!repo.defaultBranch) continue
    await scanOne(repo, false)
  }
}
