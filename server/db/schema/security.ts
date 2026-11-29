import {
  pgTable,
  uuid,
  text,
  boolean,
  timestamp,
  uniqueIndex,
  index,
  check,
  jsonb,
} from 'drizzle-orm/pg-core'
import { sql } from 'drizzle-orm'
import { repositories } from './github.ts'
import { runs } from './runs.ts'

export const securityFindings = pgTable(
  'security_findings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    repositoryId: uuid('repository_id')
      .notNull()
      .references(() => repositories.id, { onDelete: 'restrict' }),
    packageName: text('package_name').notNull(),
    installedVersion: text('installed_version').notNull(),
    advisoryId: text('advisory_id').notNull(),
    cveAliases: jsonb('cve_aliases')
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    severity: text('severity').notNull(),
    fixedVersion: text('fixed_version'),
    summary: text('summary').notNull().default(''),
    status: text('status').notNull().default('open'),
    runId: uuid('run_id').references(() => runs.id, { onDelete: 'set null' }),
    scannedSha: text('scanned_sha').notNull(),
    firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    // M3-2: Code vulnerability fields
    cweId: text('cwe_id'),
    reproduced: boolean('reproduced').notNull().default(false),
    oracleStatus: text('oracle_status'),
  },
  (table) => [
    uniqueIndex('security_findings_repo_pkg_advisory_uidx').on(
      table.repositoryId,
      table.packageName,
      table.advisoryId,
    ),
    index('security_findings_repo_status_idx').on(table.repositoryId, table.status),
    index('security_findings_repo_last_seen_idx').on(table.repositoryId, table.lastSeenAt),
    index('security_findings_cwe_idx')
      .on(table.repositoryId, table.cweId)
      .where(sql`${table.cweId} IS NOT NULL`),
    check(
      'security_findings_status_check',
      sql`${table.status} in ('open', 'fixing', 'fixed', 'ignored', 'scanner_error', 'reproduced')`,
    ),
    check(
      'security_findings_severity_check',
      sql`${table.severity} in ('critical', 'high', 'moderate', 'low')`,
    ),
    check(
      'security_findings_oracle_status_check',
      sql`${table.oracleStatus} is null or ${table.oracleStatus} in ('pending', 'passed', 'failed', 'inconclusive')`,
    ),
  ],
)

/** One row per repository: the scan the panel reads, including a scan that stored nothing. */
export const repositorySecurityScans = pgTable(
  'repository_security_scans',
  {
    repositoryId: uuid('repository_id')
      .primaryKey()
      .references(() => repositories.id, { onDelete: 'cascade' }),
    status: text('status').notNull(),
    scannedSha: text('scanned_sha'),
    error: text('error'),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'repository_security_scans_status_check',
      sql`${table.status} in ('queued', 'running', 'complete', 'incomplete', 'skipped')`,
    ),
  ],
)
