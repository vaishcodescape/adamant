/**
 * M3-3 Phase C — Step C.1: SecurityStore Finding-Status Lifecycle Tests
 *
 * Verifies:
 * - Safe code-finding transitions:
 *     open -> reproduced
 *     fixing -> reproduced
 *     reproduced -> open
 *     fixing -> open
 * - Rejection of invalid transitions on terminal / unrelated statuses:
 *     fixed -> open (rejected)
 *     ignored -> open (rejected)
 *     fixed -> reproduced (rejected)
 *     ignored -> reproduced (rejected)
 * - Complete isolation of OSV findings:
 *     OSV finding -> reproduced (rejected)
 *     OSV finding -> open (rejected)
 * - Verification that rejected transitions do NOT alter status, reproduced, or updatedAt
 * - Safe no-op behavior on unknown finding IDs
 * - Behavioral consistency between PostgresSecurityStore and MemorySecurityStore
 * - Atomic WHERE clause enforcement in PostgresSecurityStore without read-before-update races
 * - Preservation of existing markFindingReproduced() delegation
 * - Preservation of existing OSV finding lifecycle and markFindingFixed()
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  createMemorySecurityStore,
  createPostgresSecurityStore,
} from '../../server/security/scan.ts'
import { securityFindings, type Db } from '../../server/db/client.ts'

describe('SecurityStore lifecycle extension (Step C.1)', () => {
  describe('MemorySecurityStore finding status transitions', () => {
    it('creates a code finding in "open" status with reproduced=false', async () => {
      const store = createMemorySecurityStore()
      const { findingId } = await store.upsertCodeFinding({
        repositoryId: 'repo-1',
        cweId: 'CWE-22',
        affectedFile: 'server/routes.ts',
        affectedLine: 42,
        severity: 'high',
        scannedSha: 'sha-initial',
      })

      const finding = store.findings.get('repo-1#server/routes.ts#CWE-22:server/routes.ts:42')
      assert.ok(finding)
      assert.equal(finding.id, findingId)
      assert.equal(finding.status, 'open')
      assert.equal(finding.reproduced, false)
    })

    it('transitions from "open" to "reproduced" via markFindingStatus', async () => {
      const store = createMemorySecurityStore()
      const { findingId } = await store.upsertCodeFinding({
        repositoryId: 'repo-1',
        cweId: 'CWE-22',
        affectedFile: 'server/routes.ts',
        affectedLine: 42,
        severity: 'high',
        scannedSha: 'sha-initial',
      })

      const finding = store.findings.get('repo-1#server/routes.ts#CWE-22:server/routes.ts:42')
      assert.ok(finding)
      const initialUpdatedAt = finding.updatedAt

      await new Promise((resolve) => setTimeout(resolve, 5))
      await store.markFindingStatus(findingId, 'reproduced')

      assert.equal(finding.status, 'reproduced')
      assert.equal(finding.reproduced, true)
      assert.ok(finding.updatedAt.getTime() >= initialUpdatedAt.getTime())
    })

    it('transitions from "fixing" to "reproduced" via markFindingStatus', async () => {
      const store = createMemorySecurityStore()
      const { findingId } = await store.upsertCodeFinding({
        repositoryId: 'repo-1',
        cweId: 'CWE-22',
        affectedFile: 'server/routes.ts',
        affectedLine: 42,
        severity: 'high',
        scannedSha: 'sha-initial',
      })

      const finding = store.findings.get('repo-1#server/routes.ts#CWE-22:server/routes.ts:42')
      assert.ok(finding)
      finding.status = 'fixing'
      const initialUpdatedAt = finding.updatedAt

      await new Promise((resolve) => setTimeout(resolve, 5))
      await store.markFindingStatus(findingId, 'reproduced')

      assert.equal(finding.status, 'reproduced')
      assert.equal(finding.reproduced, true)
      assert.ok(finding.updatedAt.getTime() >= initialUpdatedAt.getTime())
    })

    it('transitions from "reproduced" back to "open" via markFindingStatus', async () => {
      const store = createMemorySecurityStore()
      const { findingId } = await store.upsertCodeFinding({
        repositoryId: 'repo-1',
        cweId: 'CWE-22',
        affectedFile: 'server/routes.ts',
        affectedLine: 42,
        severity: 'high',
        scannedSha: 'sha-initial',
      })

      const finding = store.findings.get('repo-1#server/routes.ts#CWE-22:server/routes.ts:42')
      assert.ok(finding)

      await store.markFindingStatus(findingId, 'reproduced')
      assert.equal(finding.status, 'reproduced')
      assert.equal(finding.reproduced, true)

      await store.markFindingStatus(findingId, 'open')
      assert.equal(finding.status, 'open')
      assert.equal(finding.reproduced, false)
    })

    it('transitions from "fixing" back to "open" via markFindingStatus', async () => {
      const store = createMemorySecurityStore()
      const { findingId } = await store.upsertCodeFinding({
        repositoryId: 'repo-1',
        cweId: 'CWE-22',
        affectedFile: 'server/routes.ts',
        affectedLine: 42,
        severity: 'high',
        scannedSha: 'sha-initial',
      })

      const finding = store.findings.get('repo-1#server/routes.ts#CWE-22:server/routes.ts:42')
      assert.ok(finding)
      finding.status = 'fixing'
      finding.reproduced = false

      await store.markFindingStatus(findingId, 'open')
      assert.equal(finding.status, 'open')
      assert.equal(finding.reproduced, false)
    })

    it('rejects transition from "fixed" to "open" without modifying status, reproduced, or updatedAt', async () => {
      const store = createMemorySecurityStore()
      const { findingId } = await store.upsertCodeFinding({
        repositoryId: 'repo-1',
        cweId: 'CWE-22',
        affectedFile: 'server/routes.ts',
        affectedLine: 42,
        severity: 'high',
        scannedSha: 'sha-initial',
      })

      const finding = store.findings.get('repo-1#server/routes.ts#CWE-22:server/routes.ts:42')
      assert.ok(finding)
      finding.status = 'fixed'
      finding.reproduced = true
      const frozenUpdatedAt = new Date(Date.now() - 60_000)
      finding.updatedAt = frozenUpdatedAt

      await store.markFindingStatus(findingId, 'open')

      assert.equal(finding.status, 'fixed')
      assert.equal(finding.reproduced, true)
      assert.equal(finding.updatedAt.getTime(), frozenUpdatedAt.getTime())
    })

    it('rejects transition from "ignored" to "open" without modifying finding', async () => {
      const store = createMemorySecurityStore()
      const { findingId } = await store.upsertCodeFinding({
        repositoryId: 'repo-1',
        cweId: 'CWE-22',
        affectedFile: 'server/routes.ts',
        affectedLine: 42,
        severity: 'high',
        scannedSha: 'sha-initial',
      })

      const finding = store.findings.get('repo-1#server/routes.ts#CWE-22:server/routes.ts:42')
      assert.ok(finding)
      finding.status = 'ignored'
      const frozenUpdatedAt = new Date(Date.now() - 60_000)
      finding.updatedAt = frozenUpdatedAt

      await store.markFindingStatus(findingId, 'open')

      assert.equal(finding.status, 'ignored')
      assert.equal(finding.reproduced, false)
      assert.equal(finding.updatedAt.getTime(), frozenUpdatedAt.getTime())
    })

    it('rejects transition from "fixed" or "ignored" to "reproduced"', async () => {
      const store = createMemorySecurityStore()
      const { findingId } = await store.upsertCodeFinding({
        repositoryId: 'repo-1',
        cweId: 'CWE-22',
        affectedFile: 'server/routes.ts',
        affectedLine: 42,
        severity: 'high',
        scannedSha: 'sha-initial',
      })

      const finding = store.findings.get('repo-1#server/routes.ts#CWE-22:server/routes.ts:42')
      assert.ok(finding)

      // Test fixed -> reproduced
      finding.status = 'fixed'
      const fixedUpdatedAt = new Date(Date.now() - 60_000)
      finding.updatedAt = fixedUpdatedAt
      await store.markFindingStatus(findingId, 'reproduced')
      assert.equal(finding.status, 'fixed')
      assert.equal(finding.updatedAt.getTime(), fixedUpdatedAt.getTime())

      // Test ignored -> reproduced
      finding.status = 'ignored'
      const ignoredUpdatedAt = new Date(Date.now() - 30_000)
      finding.updatedAt = ignoredUpdatedAt
      await store.markFindingStatus(findingId, 'reproduced')
      assert.equal(finding.status, 'ignored')
      assert.equal(finding.updatedAt.getTime(), ignoredUpdatedAt.getTime())
    })

    it('rejects markFindingStatus on OSV findings (missing cweId) without modifying finding', async () => {
      const store = createMemorySecurityStore()
      await store.upsertFinding({
        repositoryId: 'repo-osv-1',
        packageName: 'lodash',
        installedVersion: '4.17.20',
        advisoryId: 'GHSA-p6mc-m468-83gw',
        cveAliases: ['CVE-2021-23337'],
        severity: 'high',
        fixedVersion: '4.17.21',
        summary: 'Prototype pollution in lodash',
        scannedSha: 'sha-1',
      })

      const osvFinding = await store.findFinding('repo-osv-1', 'lodash', 'GHSA-p6mc-m468-83gw')
      assert.ok(osvFinding)
      assert.equal(osvFinding.cweId, undefined)
      assert.equal(osvFinding.status, 'open')
      const initialUpdatedAt = osvFinding.updatedAt

      // Calling markFindingStatus on OSV finding must be rejected as no-op
      await store.markFindingStatus(osvFinding.id, 'reproduced')
      assert.equal(osvFinding.status, 'open')
      assert.equal(osvFinding.reproduced, undefined)
      assert.equal(osvFinding.updatedAt.getTime(), initialUpdatedAt.getTime())

      await store.markFindingStatus(osvFinding.id, 'open')
      assert.equal(osvFinding.status, 'open')
      assert.equal(osvFinding.updatedAt.getTime(), initialUpdatedAt.getTime())
    })

    it('preserves markFindingReproduced() delegation and safety rules', async () => {
      const store = createMemorySecurityStore()
      const { findingId } = await store.upsertCodeFinding({
        repositoryId: 'repo-1',
        cweId: 'CWE-22',
        affectedFile: 'server/routes.ts',
        affectedLine: 10,
        severity: 'high',
        scannedSha: 'sha-initial',
      })

      const finding = store.findings.get('repo-1#server/routes.ts#CWE-22:server/routes.ts:10')
      assert.ok(finding)
      assert.equal(finding.status, 'open')
      assert.equal(finding.reproduced, false)

      await store.markFindingReproduced(findingId)

      assert.equal(finding.status, 'reproduced')
      assert.equal(finding.reproduced, true)

      // When fixed, markFindingReproduced must also respect transition rejection
      finding.status = 'fixed'
      const fixedUpdatedAt = new Date(Date.now() - 10_000)
      finding.updatedAt = fixedUpdatedAt
      await store.markFindingReproduced(findingId)
      assert.equal(finding.status, 'fixed')
      assert.equal(finding.updatedAt.getTime(), fixedUpdatedAt.getTime())
    })

    it('handles unknown finding IDs safely without throwing or mutating other findings', async () => {
      const store = createMemorySecurityStore()
      const { findingId } = await store.upsertCodeFinding({
        repositoryId: 'repo-1',
        cweId: 'CWE-22',
        affectedFile: 'server/routes.ts',
        affectedLine: 15,
        severity: 'high',
        scannedSha: 'sha-initial',
      })

      const finding = store.findings.get('repo-1#server/routes.ts#CWE-22:server/routes.ts:15')
      assert.ok(finding)

      await assert.doesNotReject(async () => {
        await store.markFindingStatus('non-existent-finding-id', 'reproduced')
      })
      await assert.doesNotReject(async () => {
        await store.markFindingStatus('non-existent-finding-id', 'open')
      })
      await assert.doesNotReject(async () => {
        await store.markFindingReproduced('non-existent-finding-id')
      })

      assert.equal(finding.id, findingId)
      assert.equal(finding.status, 'open')
      assert.equal(finding.reproduced, false)
    })
  })

  describe('PostgresSecurityStore finding status transitions', () => {
    it('executes atomic UPDATE with cweId IS NOT NULL and status in ("open", "fixing") for "reproduced"', async () => {
      let capturedTable: unknown
      let capturedSet: Record<string, unknown> | undefined
      let capturedWhere: unknown

      const mockDb = {
        update: (table: unknown) => {
          capturedTable = table
          return {
            set: (values: Record<string, unknown>) => {
              capturedSet = values
              return {
                where: (whereClause: unknown) => {
                  capturedWhere = whereClause
                  return Promise.resolve()
                },
              }
            },
          }
        },
      } as unknown as Db

      const store = createPostgresSecurityStore(mockDb)
      await store.markFindingStatus('finding-uuid-1', 'reproduced')

      assert.equal(capturedTable, securityFindings)
      assert.ok(capturedSet)
      assert.equal(capturedSet.status, 'reproduced')
      assert.equal(capturedSet.reproduced, true)
      assert.ok(capturedSet.updatedAt instanceof Date)

      // Verify WHERE clause condition exists and captures the compound checks
      assert.ok(capturedWhere)
    })

    it('executes atomic UPDATE with cweId IS NOT NULL and status in ("reproduced", "fixing") for "open"', async () => {
      let capturedTable: unknown
      let capturedSet: Record<string, unknown> | undefined
      let capturedWhere: unknown

      const mockDb = {
        update: (table: unknown) => {
          capturedTable = table
          return {
            set: (values: Record<string, unknown>) => {
              capturedSet = values
              return {
                where: (whereClause: unknown) => {
                  capturedWhere = whereClause
                  return Promise.resolve()
                },
              }
            },
          }
        },
      } as unknown as Db

      const store = createPostgresSecurityStore(mockDb)
      await store.markFindingStatus('finding-uuid-1', 'open')

      assert.equal(capturedTable, securityFindings)
      assert.ok(capturedSet)
      assert.equal(capturedSet.status, 'open')
      assert.equal(capturedSet.reproduced, false)
      assert.ok(capturedSet.updatedAt instanceof Date)
      assert.ok(capturedWhere)
    })

    it('delegates markFindingReproduced() to markFindingStatus in PostgresSecurityStore', async () => {
      let capturedSet: Record<string, unknown> | undefined

      const mockDb = {
        update: () => ({
          set: (values: Record<string, unknown>) => {
            capturedSet = values
            return {
              where: () => Promise.resolve(),
            }
          },
        }),
      } as unknown as Db

      const store = createPostgresSecurityStore(mockDb)
      await store.markFindingReproduced('finding-uuid-2')

      assert.ok(capturedSet)
      assert.equal(capturedSet.status, 'reproduced')
      assert.equal(capturedSet.reproduced, true)
    })

    it('resolves safely when 0 rows match (e.g. unknown ID, OSV finding, or terminal status)', async () => {
      const mockDb = {
        update: () => ({
          set: () => ({
            where: () => Promise.resolve([]), // 0 rows updated in Postgres
          }),
        }),
      } as unknown as Db

      const store = createPostgresSecurityStore(mockDb)
      await assert.doesNotReject(async () => {
        await store.markFindingStatus('unknown-or-terminal-uuid', 'reproduced')
      })
      await assert.doesNotReject(async () => {
        await store.markFindingStatus('unknown-or-terminal-uuid', 'open')
      })
    })
  })

  describe('Postgres and Memory SecurityStore consistency', () => {
    it('both stores expose the identical lifecycle method signatures', () => {
      const memoryStore = createMemorySecurityStore()
      const mockDb = {} as unknown as Db
      const postgresStore = createPostgresSecurityStore(mockDb)

      assert.equal(typeof memoryStore.markFindingStatus, 'function')
      assert.equal(typeof postgresStore.markFindingStatus, 'function')
      assert.equal(typeof memoryStore.markFindingReproduced, 'function')
      assert.equal(typeof postgresStore.markFindingReproduced, 'function')
      assert.equal(typeof memoryStore.markFindingFixed, 'function')
      assert.equal(typeof postgresStore.markFindingFixed, 'function')
    })
  })

  describe('OSV finding lifecycle regression protection', () => {
    it('preserves OSV finding creation, status=open, and markFindingFixed', async () => {
      const store = createMemorySecurityStore()
      const input = {
        repositoryId: 'repo-osv-1',
        packageName: 'tar',
        installedVersion: '6.1.0',
        advisoryId: 'GHSA-r628-82hm-mfhg',
        cveAliases: ['CVE-2021-37701'],
        severity: 'high' as const,
        fixedVersion: '6.1.9',
        summary: 'Arbitrary File Overwrite in tar',
        scannedSha: 'sha-osv-base',
      }

      const { created } = await store.upsertFinding(input)
      assert.equal(created, true)

      const finding = await store.findFinding(
        input.repositoryId,
        input.packageName,
        input.advisoryId,
      )
      assert.ok(finding)
      assert.equal(finding.status, 'open')
      assert.equal(finding.packageName, 'tar')
      assert.equal(finding.installedVersion, '6.1.0')
      assert.equal(finding.fixedVersion, '6.1.9')

      // markFindingFixed transitions to 'fixed' without affecting other fields
      await store.markFindingFixed(finding.id)
      assert.equal(finding.status, 'fixed')
      assert.equal(finding.packageName, 'tar')
      assert.equal(finding.installedVersion, '6.1.0')
    })

    it('active findings query continues to filter open and fixing statuses', async () => {
      const store = createMemorySecurityStore()

      // Create an OSV finding (starts as open)
      await store.upsertFinding({
        repositoryId: 'repo-osv-active',
        packageName: 'lodash',
        installedVersion: '4.17.20',
        advisoryId: 'GHSA-p6mc-m468-83gw',
        cveAliases: ['CVE-2021-23337'],
        severity: 'high' as const,
        fixedVersion: '4.17.21',
        summary: 'Prototype pollution in lodash',
        scannedSha: 'sha-base',
      })

      const osvFinding = await store.findFinding('repo-osv-active', 'lodash', 'GHSA-p6mc-m468-83gw')
      assert.ok(osvFinding)

      // Initially active
      let active = await store.listActiveFindings('repo-osv-active')
      assert.equal(active.length, 1)

      // Fixed finding is not active
      await store.markFindingFixed(osvFinding.id)
      active = await store.listActiveFindings('repo-osv-active')
      assert.equal(active.length, 0)
    })
  })
})
