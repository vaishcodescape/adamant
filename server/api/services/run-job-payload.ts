import {
  CodeVulnerabilityRepairSchema,
  ConflictRepairSchema,
  HealModelSettingsSchema,
  VulnerabilityRepairSchema,
  type CodeVulnerabilityRepair,
  type ConflictRepair,
  type HealModelSettings,
  type VulnerabilityRepair,
} from '@adamant/contract'
import { and, desc, eq } from 'drizzle-orm'
import {
  auditEvents,
  conflictResolutions,
  repositories,
  repositoryHealSettings,
  securityFindings,
  type Db,
} from '../../db/client.ts'

export type DurableGraphStepPayload = {
  readonly modelSettings?: HealModelSettings
  readonly conflictRepair?: ConflictRepair
  readonly vulnerabilityRepair?: VulnerabilityRepair
  readonly codeVulnerabilityRepair?: CodeVulnerabilityRepair
  readonly upgradeDiff?: string
}

export class RunRepairMetadataError extends Error {
  readonly reason: string
  constructor(message: string, reason = 'missing_or_corrupt_repair_metadata') {
    super(message)
    this.name = 'RunRepairMetadataError'
    this.reason = reason
  }
}

/** `CWE-22:<file>:<line>` -> the line, when the advisory id carries one. */
export function codeFindingLine(advisoryId: string, cweId: string): number | undefined {
  const rest = advisoryId.slice(cweId.length + 1)
  const colon = rest.lastIndexOf(':')
  if (colon === -1) return undefined
  const line = Number(rest.slice(colon + 1))
  return Number.isInteger(line) && line > 0 ? line : undefined
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function extractFindingIdFromKey(idempotencyKey: string | null | undefined): string | null {
  if (!idempotencyKey) return null
  const match = /^(?:code-)?security:([^:]+):/i.exec(idempotencyKey)
  const candidate = match?.[1]
  return candidate && UUID_REGEX.test(candidate) ? candidate : null
}

function asObject(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

type DurableExecutor = Pick<Db, 'select'>

export interface RunIdentityForPayload {
  readonly id: string
  readonly kind: string
  readonly repositoryId: string
  readonly sourceSha: string
  readonly idempotencyKey?: string | null
}

/**
 * Reconstructs durable execution metadata (`modelSettings`, `conflictRepair`,
 * `vulnerabilityRepair`, `codeVulnerabilityRepair`, `upgradeDiff`) for a persisted
 * run before re-enqueuing or executing `graph_step`.
 *
 * Specialized runs (`conflict`, `security`) fail closed with `RunRepairMetadataError`
 * when required domain metadata is absent or fails schema/SHA validation, ensuring
 * a specialized heal is never silently downgraded to a generic CI heal.
 */
export async function resolveDurableGraphStepPayload(
  executor: DurableExecutor,
  run: RunIdentityForPayload,
): Promise<DurableGraphStepPayload> {
  const [queuedEvent] = await executor
    .select({ payload: auditEvents.payload })
    .from(auditEvents)
    .where(and(eq(auditEvents.runId, run.id), eq(auditEvents.eventType, 'run.queued')))
    .orderBy(desc(auditEvents.createdAt))
    .limit(1)

  const queuedPayload = asObject(queuedEvent?.payload)

  let modelSettings: HealModelSettings | undefined
  if (
    queuedPayload &&
    'modelSettings' in queuedPayload &&
    queuedPayload.modelSettings !== undefined
  ) {
    const parsed = HealModelSettingsSchema.safeParse(queuedPayload.modelSettings)
    if (!parsed.success) {
      throw new RunRepairMetadataError(
        `Corrupt modelSettings persisted in run.queued for run ${run.id}`,
        'corrupt_model_settings',
      )
    }
    modelSettings = parsed.data
  } else {
    const [policy] = await executor
      .select({ modelSettings: repositoryHealSettings.modelSettings })
      .from(repositoryHealSettings)
      .where(eq(repositoryHealSettings.repositoryId, run.repositoryId))
      .limit(1)
    if (policy?.modelSettings) {
      const parsed = HealModelSettingsSchema.safeParse(policy.modelSettings)
      if (!parsed.success) {
        throw new RunRepairMetadataError(
          `Corrupt repository modelSettings for repository ${run.repositoryId}`,
          'corrupt_model_settings',
        )
      }
      modelSettings = parsed.data
    }
  }

  const upgradeDiff =
    queuedPayload &&
    typeof queuedPayload.upgradeDiff === 'string' &&
    queuedPayload.upgradeDiff.length > 0
      ? queuedPayload.upgradeDiff
      : undefined

  if (run.kind === 'conflict') {
    let conflictRepair: ConflictRepair | undefined
    if (
      queuedPayload &&
      'conflictRepair' in queuedPayload &&
      queuedPayload.conflictRepair !== undefined
    ) {
      const parsed = ConflictRepairSchema.safeParse(queuedPayload.conflictRepair)
      if (!parsed.success) {
        throw new RunRepairMetadataError(
          `Corrupt conflictRepair persisted in run.queued for run ${run.id}`,
          'corrupt_conflict_repair',
        )
      }
      conflictRepair = parsed.data
    } else {
      const [row] = await executor
        .select({
          prNumber: conflictResolutions.prNumber,
          sourceBranch: conflictResolutions.sourceBranch,
          sourceSha: conflictResolutions.sourceSha,
          targetBranch: conflictResolutions.targetBranch,
          targetSha: conflictResolutions.targetSha,
        })
        .from(conflictResolutions)
        .where(eq(conflictResolutions.runId, run.id))
        .orderBy(desc(conflictResolutions.updatedAt))
        .limit(1)
      if (!row) {
        throw new RunRepairMetadataError(
          `Missing conflict resolution metadata for conflict run ${run.id}`,
          'missing_conflict_repair',
        )
      }
      const parsed = ConflictRepairSchema.safeParse({
        ...(row.prNumber !== null ? { prNumber: row.prNumber } : {}),
        sourceBranch: row.sourceBranch,
        sourceSha: row.sourceSha,
        targetBranch: row.targetBranch,
        targetSha: row.targetSha,
      })
      if (!parsed.success) {
        throw new RunRepairMetadataError(
          `Incomplete or invalid conflict resolution metadata for conflict run ${run.id}`,
          'corrupt_conflict_repair',
        )
      }
      conflictRepair = parsed.data
    }

    if (conflictRepair.sourceSha !== run.sourceSha) {
      throw new RunRepairMetadataError(
        `Conflict repair sourceSha (${conflictRepair.sourceSha}) does not match run ${run.id} (${run.sourceSha})`,
        'sha_mismatch',
      )
    }

    return {
      ...(modelSettings ? { modelSettings } : {}),
      conflictRepair,
    }
  }

  if (run.kind === 'security') {
    const rawCode = queuedPayload?.codeVulnerabilityRepair
    const rawVuln = queuedPayload?.vulnerabilityRepair
    const hasQueuedVuln = rawVuln !== undefined
    const hasQueuedCode = rawCode !== undefined

    if (hasQueuedVuln && hasQueuedCode) {
      throw new RunRepairMetadataError(
        `Ambiguous security repair metadata in run.queued for run ${run.id}`,
        'ambiguous_security_repair',
      )
    }

    let vulnerabilityRepair: VulnerabilityRepair | undefined
    let codeVulnerabilityRepair: CodeVulnerabilityRepair | undefined

    if (hasQueuedCode) {
      const parsed = CodeVulnerabilityRepairSchema.safeParse(rawCode)
      if (!parsed.success) {
        throw new RunRepairMetadataError(
          `Corrupt codeVulnerabilityRepair persisted in run.queued for run ${run.id}`,
          'corrupt_security_repair',
        )
      }
      codeVulnerabilityRepair = parsed.data
    } else if (hasQueuedVuln) {
      const parsed = VulnerabilityRepairSchema.safeParse(rawVuln)
      if (!parsed.success) {
        throw new RunRepairMetadataError(
          `Corrupt vulnerabilityRepair persisted in run.queued for run ${run.id}`,
          'corrupt_security_repair',
        )
      }
      vulnerabilityRepair = parsed.data
    } else {
      let [finding] = await executor
        .select()
        .from(securityFindings)
        .where(eq(securityFindings.runId, run.id))
        .limit(1)

      if (!finding) {
        const findingIdFromKey = extractFindingIdFromKey(run.idempotencyKey)
        if (findingIdFromKey) {
          ;[finding] = await executor
            .select()
            .from(securityFindings)
            .where(
              and(
                eq(securityFindings.id, findingIdFromKey),
                eq(securityFindings.repositoryId, run.repositoryId),
              ),
            )
            .limit(1)
        }
      }

      if (!finding) {
        throw new RunRepairMetadataError(
          `Missing security finding metadata for security run ${run.id}`,
          'missing_security_repair',
        )
      }

      const [repo] = await executor
        .select({ defaultBranch: repositories.defaultBranch })
        .from(repositories)
        .where(eq(repositories.id, run.repositoryId))
        .limit(1)

      if (!repo) {
        throw new RunRepairMetadataError(
          `Missing repository ${run.repositoryId} for security run ${run.id}`,
          'missing_repository',
        )
      }

      if (finding.cweId) {
        const affectedLine = codeFindingLine(finding.advisoryId, finding.cweId)
        const parsed = CodeVulnerabilityRepairSchema.safeParse({
          findingId: finding.id,
          cweId: finding.cweId,
          advisoryId: finding.advisoryId,
          affectedFile: finding.packageName,
          ...(affectedLine !== undefined ? { affectedLine } : {}),
          severity: finding.severity,
          targetBranch: repo.defaultBranch,
          targetSha: finding.scannedSha,
        })
        if (!parsed.success) {
          throw new RunRepairMetadataError(
            `Corrupt code vulnerability finding metadata for security run ${run.id}`,
            'corrupt_security_repair',
          )
        }
        codeVulnerabilityRepair = parsed.data
      } else {
        const parsed = VulnerabilityRepairSchema.safeParse({
          findingId: finding.id,
          packageName: finding.packageName,
          installedVersion: finding.installedVersion,
          fixedVersion: finding.fixedVersion ?? '',
          advisoryId: finding.advisoryId,
          cveAliases: finding.cveAliases ?? [],
          severity: finding.severity,
          targetBranch: repo.defaultBranch,
          targetSha: finding.scannedSha,
        })
        if (!parsed.success) {
          throw new RunRepairMetadataError(
            `Corrupt dependency vulnerability finding metadata for security run ${run.id}`,
            'corrupt_security_repair',
          )
        }
        vulnerabilityRepair = parsed.data
      }
    }

    const expectedSha = codeVulnerabilityRepair?.targetSha ?? vulnerabilityRepair?.targetSha
    if (expectedSha && expectedSha !== run.sourceSha) {
      throw new RunRepairMetadataError(
        `Security repair targetSha (${expectedSha}) does not match run ${run.id} (${run.sourceSha})`,
        'sha_mismatch',
      )
    }

    return {
      ...(modelSettings ? { modelSettings } : {}),
      ...(vulnerabilityRepair ? { vulnerabilityRepair } : {}),
      ...(codeVulnerabilityRepair ? { codeVulnerabilityRepair } : {}),
      ...(upgradeDiff ? { upgradeDiff } : {}),
    }
  }

  return {
    ...(modelSettings ? { modelSettings } : {}),
    ...(upgradeDiff ? { upgradeDiff } : {}),
  }
}
