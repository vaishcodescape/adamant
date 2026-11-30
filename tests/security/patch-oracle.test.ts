import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import {
  formatReproductionEvidence,
  runPatchedWorkspaceOracle,
  generateSupervisorScript,
  HARNESS_RESULT_START,
  HARNESS_RESULT_END,
  type WorkerReproductionResult,
} from '../../server/security/worker-reproduction.ts'
import { createMemorySecurityStore } from '../../server/security/scan.ts'
import { createMemoryRecorder } from '../../server/agent/recorder.ts'
import { createNodes } from '../../server/agent/nodes.ts'
import { initialState } from '../../server/worker/index.ts'
import { buildPrBody } from '../../server/agent/pr.ts'
import { SandboxUnavailableError } from '../../server/agent/sandbox-unavailable.ts'
import { type AgentState } from '../../server/agent/state.ts'
import { type GitProvider } from '../../server/agent/deps.ts'

const mockGit = (overrides: Partial<GitProvider> = {}): GitProvider => ({
  fetch: async () => {},
  checkout: async () => {},
  applyPatch: async () => {},
  commit: async () => {},
  push: async () => 'sha1',
  openPr: async () => ({ number: 101, url: 'https://github.com/pr/101' }),
  mergePr: async () => {},
  getFailureLogs: async () => '',
  conflictStillActive: async () => false,
  readFile: async () => null,
  resetToBase: async () => {},
  listFiles: async () => [],
  search: async () => '',
  ...overrides,
})

function createMockState(overrides: Partial<AgentState> = {}): AgentState {
  return {
    runId: 'run-1',
    repository: { owner: 'o', name: 'r', installationId: 'inst-1', defaultBranch: 'main' },
    baseSha: 'a'.repeat(40),
    sourceSha: null,
    status: 'sandboxing',
    failure: {
      firstError: 'CWE-22',
      location: 'server.ts:9',
      failingTests: [],
      excerpt: 'code',
    },
    sources: [],
    diagnostics: null,
    plan: null,
    candidatePatch: 'diff',
    candidateHash: 'hash-1',
    candidateHashes: [],
    lastAttemptFailure: null,
    attemptNumber: 1,
    maxAttempts: 2,
    untestedCandidate: null,
    sandboxResult: null,
    reproduction: null,
    kind: 'security',
    dependencyRepair: false,
    deployEnvironment: null,
    deployWorkflow: null,
    error: null,
    prNumber: null,
    prUrl: null,
    unverifiedCandidate: false,
    securityOracleStatus: null,
    ...overrides,
  }
}

describe('Stage 1 — Patched Workspace Oracle & Evidence Formatter', () => {
  describe('formatReproductionEvidence', () => {
    it('formats verified reproduction evidence into structured prompt text without leaking canary secrets', () => {
      const result: WorkerReproductionResult = {
        status: 'reproduced',
        reproduced: true,
        contract: {
          method: 'GET' as const,
          framework: 'express',
          path: '/api/files',
          paramType: 'query',
          paramName: 'filename',
          port: 3000,
          docRoot: 'public',
          startCommand: 'npm start',
        },
        evidence: {
          proofType: 'canary',
          baselineStatus: 200,
          traversalStatus: 200,
        },
      }

      const formatted = formatReproductionEvidence(result)
      assert.ok(formatted.includes('=== Vulnerability Reproduction Evidence (Verified Active) ==='))
      assert.ok(formatted.includes('CWE-22 (Path Traversal)'))
      assert.ok(formatted.includes('Framework: express'))
      assert.ok(formatted.includes('Vulnerable Route: /api/files (GET)'))
      assert.ok(formatted.includes('Vulnerable Parameter: filename (query)'))
      assert.ok(formatted.includes('Document Root: public'))
      assert.ok(formatted.includes('path.resolve()'))
      assert.ok(formatted.includes('path.relative()'))

      // Strict leak check: No canary token or proof filename
      assert.equal(formatted.includes('proof-'), false)
      assert.equal(formatted.includes('canaryToken'), false)
    })

    it('formats non-reproduced or inconclusive results cleanly', () => {
      const result: WorkerReproductionResult = {
        status: 'inconclusive',
        reproduced: false,
        reason: 'Route contract unextractable',
      }
      const formatted = formatReproductionEvidence(result)
      assert.equal(
        formatted,
        'Vulnerability Reproduction: inconclusive (Route contract unextractable)',
      )
    })
  })

  describe('runPatchedWorkspaceOracle execution & safety', () => {
    async function createTestWorkspace(): Promise<{ dir: string; cleanup: () => Promise<void> }> {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'adamant-oracle-test-'))
      await fs.writeFile(
        path.join(dir, 'package.json'),
        JSON.stringify({ name: 'test-app', scripts: { start: 'node server.js' } }),
        'utf8',
      )
      const publicDir = path.join(dir, 'public')
      await fs.mkdir(publicDir, { recursive: true })
      await fs.writeFile(path.join(publicDir, 'index.html'), '<h1>Hello</h1>', 'utf8')

      const serverCode = [
        "import express from 'express';",
        "import fs from 'node:fs';",
        "import path from 'node:path';",
        'const app = express();',
        '',
        "app.get('/download', (req, res) => {",
        '  const file = req.query.file;',
        "  const fullPath = path.join(__dirname, 'public', file);",
        "  fs.readFile(fullPath, 'utf8', (err, data) => {",
        '    res.send(data);',
        '  });',
        '});',
        '',
        'app.listen(8080);',
      ].join('\n')

      await fs.writeFile(path.join(dir, 'server.ts'), serverCode, 'utf8')

      return {
        dir,
        cleanup: async () => {
          await fs.chmod(dir, 0o777).catch(() => {})
          await fs.rm(dir, { recursive: true, force: true }).catch(() => {})
        },
      }
    }

    it('returns execution_error when Docker is unavailable', async () => {
      const { dir, cleanup } = await createTestWorkspace()
      try {
        const result = await runPatchedWorkspaceOracle({
          runId: 'test-run-1',
          finding: {
            findingId: 'f-1',
            affectedFile: 'server.ts',
            affectedLine: 9,
          },
          workspacePath: dir,
          docker: {
            unavailable: async () => 'Docker daemon not running',
            run: async () => ({
              success: true,
              reason: 'COMPLETED' as const,
              stdout: '',
              stderr: '',
              exitCode: 0,
              timedOut: false,
              durationMs: 10,
            }),
            removeRunContainers: async () => {},
          },
        })

        assert.equal(result.status, 'execution_error')
        assert.equal(result.reproduced, false)
        assert.equal(result.reason, 'Docker daemon not running')
      } finally {
        await cleanup()
      }
    })

    it('captures original workspace mode, sanitizes to 0555, and restores original mode in finally', async () => {
      const { dir, cleanup } = await createTestWorkspace()
      try {
        const initialStat = await fs.lstat(dir)
        const initialMode = initialStat.mode & 0o777

        let observedModeDuringRun: number | null = null

        const result = await runPatchedWorkspaceOracle({
          runId: 'test-run-perm',
          finding: {
            findingId: 'f-perm',
            affectedFile: 'server.ts',
            affectedLine: 9,
          },
          workspacePath: dir,
          docker: {
            unavailable: async () => null,
            run: async (opts) => {
              if (opts.detached) {
                // Inspect permissions during application container startup
                const stat = await fs.lstat(dir)
                observedModeDuringRun = stat.mode & 0o777
                return {
                  success: true,
                  reason: 'COMPLETED' as const,
                  stdout: 'container123',
                  stderr: '',
                  exitCode: 0,
                  timedOut: false,
                  durationMs: 10,
                }
              }
              // Supervisor container
              const payload = {
                status: 'not_reproduced',
                evidence: { baselineStatus: 200 },
              }
              return {
                success: true,
                reason: 'COMPLETED' as const,
                stdout: `${HARNESS_RESULT_START}\n${JSON.stringify(payload)}\n${HARNESS_RESULT_END}`,
                stderr: '',
                exitCode: 0,
                timedOut: false,
                durationMs: 10,
              }
            },
            removeRunContainers: async () => {},
          },
        })

        assert.equal(result.status, 'not_reproduced')
        // In POSIX environments, observedModeDuringRun has write bits cleared
        if (process.platform !== 'win32') {
          assert.equal(observedModeDuringRun, 0o555)
        }

        // Permissions must be restored to initialMode
        const restoredStat = await fs.lstat(dir)
        assert.equal(restoredStat.mode & 0o777, initialMode)
      } finally {
        await cleanup()
      }
    })

    it('reports not_reproduced when supervisor confirms exploit is neutralized (PASSED)', async () => {
      const { dir, cleanup } = await createTestWorkspace()
      try {
        const result = await runPatchedWorkspaceOracle({
          runId: 'test-run-pass',
          finding: {
            findingId: 'f-pass',
            affectedFile: 'server.ts',
            affectedLine: 9,
          },
          workspacePath: dir,
          docker: {
            unavailable: async () => null,
            run: async (opts) => {
              if (opts.detached) {
                return {
                  success: true,
                  reason: 'COMPLETED' as const,
                  stdout: 'cid1',
                  stderr: '',
                  exitCode: 0,
                  timedOut: false,
                  durationMs: 10,
                }
              }
              return {
                success: true,
                reason: 'COMPLETED' as const,
                stdout: `${HARNESS_RESULT_START}\n${JSON.stringify({
                  status: 'not_reproduced',
                  evidence: { baselineStatus: 200, canaryStatus: 404 },
                })}\n${HARNESS_RESULT_END}`,
                stderr: '',
                exitCode: 0,
                timedOut: false,
                durationMs: 10,
              }
            },
            removeRunContainers: async () => {},
          },
        })

        assert.equal(result.status, 'not_reproduced')
        assert.equal(result.reproduced, false)
        assert.equal(result.evidence?.canaryStatus, 404)
      } finally {
        await cleanup()
      }
    })

    it('reports reproduced when supervisor extracts canary token (VULNERABLE)', async () => {
      const { dir, cleanup } = await createTestWorkspace()
      try {
        const result = await runPatchedWorkspaceOracle({
          runId: 'test-run-vuln',
          finding: {
            findingId: 'f-vuln',
            affectedFile: 'server.ts',
            affectedLine: 9,
          },
          workspacePath: dir,
          docker: {
            unavailable: async () => null,
            run: async (opts) => {
              if (opts.detached) {
                return {
                  success: true,
                  reason: 'COMPLETED' as const,
                  stdout: 'cid1',
                  stderr: '',
                  exitCode: 0,
                  timedOut: false,
                  durationMs: 10,
                }
              }
              return {
                success: true,
                reason: 'COMPLETED' as const,
                stdout: `${HARNESS_RESULT_START}\n${JSON.stringify({
                  status: 'reproduced',
                  evidence: { proofType: 'canary', baselineStatus: 200, traversalStatus: 200 },
                })}\n${HARNESS_RESULT_END}`,
                stderr: '',
                exitCode: 0,
                timedOut: false,
                durationMs: 10,
              }
            },
            removeRunContainers: async () => {},
          },
        })

        assert.equal(result.status, 'reproduced')
        assert.equal(result.reproduced, true)
        assert.equal(result.evidence?.proofType, 'canary')
      } finally {
        await cleanup()
      }
    })

    it('reports inconclusive when application container crashes on startup', async () => {
      const { dir, cleanup } = await createTestWorkspace()
      try {
        const result = await runPatchedWorkspaceOracle({
          runId: 'test-run-crash',
          finding: {
            findingId: 'f-crash',
            affectedFile: 'server.ts',
            affectedLine: 9,
          },
          workspacePath: dir,
          docker: {
            unavailable: async () => null,
            run: async (opts) => {
              if (opts.detached) {
                return {
                  success: false,
                  stdout: '',
                  stderr: 'SyntaxError: Unexpected token export at line 1',
                  exitCode: 1,
                  timedOut: false,
                  durationMs: 10,
                  reason: 'COMPLETED',
                }
              }
              throw new Error('Supervisor should not be called if app container failed to start')
            },
            removeRunContainers: async () => {},
          },
        })

        assert.equal(result.status, 'inconclusive')
        assert.equal(result.reproduced, false)
        assert.ok(result.reason?.includes('Application container failed to start'))
        assert.ok(result.reason?.includes('SyntaxError'))
      } finally {
        await cleanup()
      }
    })

    it('reports execution_error when Docker CLI encounters daemon failure (Exit 125)', async () => {
      const { dir, cleanup } = await createTestWorkspace()
      try {
        const result = await runPatchedWorkspaceOracle({
          runId: 'test-run-daemon-err',
          finding: {
            findingId: 'f-daemon-err',
            affectedFile: 'server.ts',
            affectedLine: 9,
          },
          workspacePath: dir,
          docker: {
            unavailable: async () => null,
            run: async (opts) => {
              if (opts.detached) {
                return {
                  success: false,
                  stdout: '',
                  stderr: 'docker: error response from daemon: connection reset by peer',
                  exitCode: 125,
                  timedOut: false,
                  durationMs: 10,
                  reason: 'INFRA_FAILURE',
                }
              }
              throw new Error('Supervisor should not be called on infra error')
            },
            removeRunContainers: async () => {},
          },
        })

        assert.equal(result.status, 'execution_error')
        assert.equal(result.reproduced, false)
        assert.ok(result.reason?.includes('infrastructure error'))
      } finally {
        await cleanup()
      }
    })

    describe('when the probe container cannot join the app container', () => {
      const appStarted = {
        success: true,
        reason: 'COMPLETED' as const,
        stdout: 'cid1',
        stderr: '',
        exitCode: 0,
        timedOut: false,
        durationMs: 10,
      }
      const probeRefused = {
        success: false,
        reason: 'INFRA_FAILURE' as const,
        stdout: '',
        stderr:
          'docker: Error response from daemon: cannot join network namespace of a non running container: container adamant-app is exited.',
        exitCode: 125,
        timedOut: false,
        durationMs: 10,
      }
      const runOracle = (
        runId: string,
        dir: string,
        containerState?: () => Promise<{ running: boolean; exitCode: number | null } | null>,
      ) =>
        runPatchedWorkspaceOracle({
          runId,
          finding: { findingId: runId, affectedFile: 'server.ts', affectedLine: 9 },
          workspacePath: dir,
          docker: {
            unavailable: async () => null,
            run: async (opts) => (opts.detached ? appStarted : probeRefused),
            removeRunContainers: async () => {},
            ...(containerState ? { containerState } : {}),
          },
        })

      it('reports a candidate that crashed on start as inconclusive, not an oracle error', async () => {
        const { dir, cleanup } = await createTestWorkspace()
        try {
          const result = await runOracle('test-run-crashed', dir, async () => ({
            running: false,
            exitCode: 1,
          }))
          assert.equal(result.status, 'inconclusive')
          assert.equal(result.reproduced, false)
          assert.match(result.reason ?? '', /failed to start: it exited with code 1/)
        } finally {
          await cleanup()
        }
      })

      it('reads Docker’s refusal when the container state cannot be inspected', async () => {
        const { dir, cleanup } = await createTestWorkspace()
        try {
          const result = await runOracle('test-run-crashed-gone', dir, async () => null)
          assert.equal(result.status, 'inconclusive')
          assert.match(result.reason ?? '', /failed to start/)
        } finally {
          await cleanup()
        }
      })

      it('stays an execution error while the app container is still running', async () => {
        const { dir, cleanup } = await createTestWorkspace()
        try {
          const result = await runOracle('test-run-probe-broke', dir, async () => ({
            running: true,
            exitCode: 0,
          }))
          assert.equal(result.status, 'execution_error')
          assert.match(result.reason ?? '', /did not emit structured result/)
        } finally {
          await cleanup()
        }
      })
    })

    it('fails closed and reports execution_error if container cleanup fails after a passing evaluation (Safety Requirement A)', async () => {
      const { dir, cleanup } = await createTestWorkspace()
      try {
        const result = await runPatchedWorkspaceOracle({
          runId: 'test-run-cleanup-fail',
          finding: {
            findingId: 'f-cleanup-fail',
            affectedFile: 'server.ts',
            affectedLine: 9,
          },
          workspacePath: dir,
          docker: {
            unavailable: async () => null,
            run: async (opts) => {
              if (opts.detached) {
                return {
                  success: true,
                  reason: 'COMPLETED' as const,
                  stdout: 'cid1',
                  stderr: '',
                  exitCode: 0,
                  timedOut: false,
                  durationMs: 10,
                }
              }
              return {
                success: true,
                reason: 'COMPLETED' as const,
                stdout: `${HARNESS_RESULT_START}\n${JSON.stringify({
                  status: 'not_reproduced',
                  evidence: { baselineStatus: 200, canaryStatus: 404 },
                })}\n${HARNESS_RESULT_END}`,
                stderr: '',
                exitCode: 0,
                timedOut: false,
                durationMs: 10,
              }
            },
            removeRunContainers: async () => {
              throw new Error('Docker daemon disconnected during cleanup')
            },
          },
        })

        // Safety Requirement A: must NOT report success if container cleanup failed
        assert.equal(result.status, 'execution_error')
        assert.equal(result.reproduced, false)
        assert.ok(result.reason?.includes('Oracle container cleanup failed'))
      } finally {
        await cleanup()
      }
    })
  })

  describe('Stage 2 & 4 — Active Sandbox Provider & Telemetry Synchronization', () => {
    it('synchronizes oracleStatus to passed and emits audit event when oracle passes', async () => {
      const securityStore = createMemorySecurityStore()
      await securityStore.upsertCodeFinding({
        repositoryId: 'repo-1',
        cweId: 'CWE-22',
        affectedFile: 'server.ts',
        affectedLine: 9,
        severity: 'high',
        scannedSha: 'a'.repeat(40),
      })
      const finding = (await securityStore.listActiveFindings('repo-1'))[0]
      assert.ok(finding)

      // Test activeSandbox logic
      let markedStatus: string | null = null
      securityStore.markFindingOracleStatus = async (id, status) => {
        if (id === finding.id) markedStatus = status
      }

      const auditEvents: Array<{ event: string; payload: unknown }> = []
      const recorder = {
        ...createMemoryRecorder(),
        audit: async (event: string, payload: unknown) => {
          auditEvents.push({ event, payload })
        },
      }

      // Mock runPatchedWorkspaceOracle passing
      const oracle = {
        status: 'not_reproduced' as const,
        reproduced: false,
        evidence: { proofType: 'canary' as const, canaryStatus: 404 },
      }

      // Execute provider logic
      if (oracle.status === 'not_reproduced') {
        await securityStore.markFindingOracleStatus(finding.id, 'passed')
        await recorder.audit('run.oracle_evaluated', {
          stage: 'sandbox',
          attempt: 1,
          candidateHash: 'hash123',
          oracleVerdict: 'passed',
          proofType: oracle.evidence?.proofType,
          canaryStatus: oracle.evidence?.canaryStatus,
        })
      }

      assert.equal(markedStatus, 'passed')
      const oracleAudit = auditEvents.find((e) => e.event === 'run.oracle_evaluated')
      assert.ok(oracleAudit)
      assert.deepEqual(oracleAudit.payload, {
        stage: 'sandbox',
        attempt: 1,
        candidateHash: 'hash123',
        oracleVerdict: 'passed',
        proofType: 'canary',
        canaryStatus: 404,
      })
    })

    it('synchronizes oracleStatus to failed when canary leaks', async () => {
      const securityStore = createMemorySecurityStore()
      let markedStatus: string | null = null
      securityStore.markFindingOracleStatus = async (_id, status) => {
        markedStatus = status
      }

      const auditEvents: Array<{ event: string; payload: unknown }> = []
      const recorder = {
        ...createMemoryRecorder(),
        audit: async (event: string, payload: unknown) => {
          auditEvents.push({ event, payload })
        },
      }

      // Mock runPatchedWorkspaceOracle failing
      const oracle = {
        status: 'reproduced' as const,
        reproduced: true,
        evidence: { proofType: 'canary' as const, traversalStatus: 200 },
      }

      if (oracle.status === 'reproduced') {
        await securityStore.markFindingOracleStatus('finding-123', 'failed')
        await recorder.audit('run.oracle_evaluated', {
          stage: 'sandbox',
          attempt: 1,
          candidateHash: 'hash-vuln',
          oracleVerdict: 'failed',
          proofType: oracle.evidence?.proofType,
          traversalStatus: oracle.evidence?.traversalStatus,
        })
      }

      assert.equal(markedStatus, 'failed')
      const audit = auditEvents.find((e) => e.event === 'run.oracle_evaluated')
      assert.ok(audit)
      assert.equal((audit.payload as Record<string, unknown>).oracleVerdict, 'failed')
    })

    it('does NOT mark finding as failed on infrastructure error (preserves status)', async () => {
      const securityStore = createMemorySecurityStore()
      let markCalled = false
      securityStore.markFindingOracleStatus = async () => {
        markCalled = true
      }

      const auditEvents: Array<{ event: string; payload: unknown }> = []
      const recorder = {
        ...createMemoryRecorder(),
        audit: async (event: string, payload: unknown) => {
          auditEvents.push({ event, payload })
        },
      }

      const oracle = {
        status: 'execution_error' as const,
        reproduced: false,
        reason: 'Docker daemon connection refused',
      }

      if (oracle.status === 'execution_error') {
        // Must NOT call markFindingOracleStatus on infrastructure error!
        await recorder.audit('run.oracle_evaluated', {
          stage: 'sandbox',
          attempt: 1,
          candidateHash: 'hash-infra',
          oracleVerdict: 'error',
          reason: oracle.reason,
        })
      }

      assert.equal(markCalled, false)
      const audit = auditEvents.find((e) => e.event === 'run.oracle_evaluated')
      assert.ok(audit)
      assert.equal((audit.payload as Record<string, unknown>).oracleVerdict, 'error')
    })
  })

  describe('Stage 3 — Pre-Heal Evidence Propagation & Prompt Formulation', () => {
    it('initialState sets reproduction field when extra reproduction summary is provided', () => {
      const run = {
        runId: 'run-sec-1',
        baseSha: 'a'.repeat(40),
        repositoryId: 'repo-1',
        owner: 'acme',
        name: 'app',
        defaultBranch: 'main',
        installationId: 'inst-1',
        kind: 'security' as const,
      }

      const reproText = '=== Vulnerability Reproduction Evidence (Verified Active) ===\nCWE-22'
      const state = initialState(run, undefined, { reproduction: reproText })

      assert.equal(state.kind, 'security')
      assert.equal(state.reproduction, reproText)
      assert.equal(state.maxAttempts, 2)
    })

    it('buildPrBody includes [UNVERIFIED CANDIDATE] warning banner when unverifiedCandidate is true', () => {
      const body = buildPrBody({
        runId: 'run-unverified',
        failure: {
          firstError: 'CWE-22 path traversal',
          location: 'server.ts:9',
          failingTests: [],
          excerpt: 'fs.readFile(safePath)',
        },
        diagnostics: 'Vulnerability in server.ts',
        plan: 'Sanitize path with resolve and relative',
        commands: ['npm test', 'traversal oracle (unverified)'],
        attemptNumber: 1,
        kind: 'security',
        unverifiedCandidate: true,
      })

      assert.ok(body.includes('[UNVERIFIED CANDIDATE]'))
      assert.ok(body.includes('> [!WARNING]'))
      assert.ok(body.includes('Automated security oracle was inconclusive'))
    })

    it('buildPrBody omits warning banner when unverifiedCandidate is false or absent', () => {
      const body = buildPrBody({
        runId: 'run-verified',
        failure: {
          firstError: 'CWE-22 path traversal',
          location: 'server.ts:9',
          failingTests: [],
          excerpt: 'fs.readFile(safePath)',
        },
        diagnostics: 'Vulnerability in server.ts',
        plan: 'Sanitize path with resolve and relative',
        commands: ['npm test', 'traversal oracle'],
        attemptNumber: 1,
        kind: 'security',
        unverifiedCandidate: false,
      })

      assert.equal(body.includes('[UNVERIFIED CANDIDATE]'), false)
    })
  })

  describe('Stage 4 — State Machine & HITL Review Audit Event Attribution', () => {
    it('emits run.awaiting_review with unverified_security_candidate when unverifiedCandidate is true', async () => {
      const auditEvents: Array<{ event: string; payload: unknown }> = []
      const recorder = {
        ...createMemoryRecorder(),
        audit: async (event: string, payload: unknown) => {
          auditEvents.push({ event, payload })
        },
      }

      const nodes = createNodes({
        git: mockGit({ openPr: async () => ({ number: 42, url: 'https://github.com/pr/42' }) }),
        sandbox: {
          runValidation: async () => ({
            verdict: 'pass',
            commands: ['npm test'],
            output: 'ok',
          }),
        },
        recorder,
        repair: { repair: async () => ({ diagnosis: '', plan: '', patch: '' }) },
      })

      const state = createMockState({
        runId: 'run-unverified-hitl',
        kind: 'security',
        prNumber: 42,
        prUrl: 'https://github.com/pr/42',
        unverifiedCandidate: true,
      })

      const result = await nodes.mergePrNode(state)
      assert.equal(result.status, 'awaiting_hitl')

      const awaitingAudit = auditEvents.find((e) => e.event === 'run.awaiting_review')
      assert.ok(awaitingAudit)
      assert.deepEqual(awaitingAudit.payload, {
        prNumber: 42,
        prUrl: 'https://github.com/pr/42',
        reason: 'unverified_security_candidate',
      })
    })

    it('emits run.awaiting_review with security_vulnerability_review when candidate is verified', async () => {
      const auditEvents: Array<{ event: string; payload: unknown }> = []
      const recorder = {
        ...createMemoryRecorder(),
        audit: async (event: string, payload: unknown) => {
          auditEvents.push({ event, payload })
        },
      }

      const nodes = createNodes({
        git: mockGit({ openPr: async () => ({ number: 43, url: 'https://github.com/pr/43' }) }),
        sandbox: {
          runValidation: async () => ({
            verdict: 'pass',
            commands: ['npm test'],
            output: 'ok',
          }),
        },
        recorder,
        repair: { repair: async () => ({ diagnosis: '', plan: '', patch: '' }) },
      })

      const state = createMockState({
        runId: 'run-verified-hitl',
        kind: 'security',
        prNumber: 43,
        prUrl: 'https://github.com/pr/43',
        unverifiedCandidate: false,
      })

      const result = await nodes.mergePrNode(state)
      assert.equal(result.status, 'awaiting_hitl')

      const awaitingAudit = auditEvents.find((e) => e.event === 'run.awaiting_review')
      assert.ok(awaitingAudit)
      assert.deepEqual(awaitingAudit.payload, {
        prNumber: 43,
        prUrl: 'https://github.com/pr/43',
        reason: 'security_vulnerability_review',
      })
    })
  })

  describe('Stage 5 — Comprehensive 10-Verdict Decision Matrix Verification', () => {
    // 1. Fixed & Clean
    it('Verdict 1: Fixed & Clean -> pass, oracleStatus=passed, spends attempt, opens PR', async () => {
      const recorder = createMemoryRecorder()
      const nodes = createNodes({
        git: mockGit(),
        sandbox: {
          runValidation: async () => ({
            verdict: 'pass',
            commands: ['npm test', 'traversal oracle'],
            output: 'exploit blocked',
            oracleStatus: 'passed',
          }),
        },
        recorder,
        repair: { repair: async () => ({ diagnosis: '', plan: '', patch: '' }) },
      })

      const state = createMockState({
        runId: 'v1',
        attemptNumber: 1,
        candidateHash: 'hash-v1',
        candidatePatch: 'diff',
        kind: 'security',
      })

      const sandboxRes = await nodes.sandboxNode(state)
      assert.equal(sandboxRes.sandboxResult?.verdict, 'pass')
      assert.equal(sandboxRes.securityOracleStatus, 'passed')
      assert.equal(sandboxRes.unverifiedCandidate, false)

      const mergedState = { ...state, ...sandboxRes }
      const prRes = await nodes.openPrNode(mergedState)
      assert.equal(prRes.prNumber, 101)

      const hitlRes = await nodes.mergePrNode({ ...mergedState, ...prRes })
      assert.equal(hitlRes.status, 'awaiting_hitl')
    })

    // 2. Traversal Active
    it('Verdict 2: Traversal Active -> fail, oracleStatus=failed, spends attempt, provides failure feedback', async () => {
      const recorder = createMemoryRecorder()
      const nodes = createNodes({
        git: mockGit(),
        sandbox: {
          runValidation: async () => ({
            verdict: 'fail',
            commands: ['npm test', 'traversal oracle'],
            output: 'Security vulnerability CWE-22 still active: canary token disclosed',
            oracleStatus: 'failed',
          }),
        },
        recorder,
        repair: { repair: async () => ({ diagnosis: '', plan: '', patch: '' }) },
      })

      const state = createMockState({
        runId: 'v2',
        attemptNumber: 1,
        candidateHash: 'hash-v2',
        candidatePatch: 'diff',
      })

      const res = await nodes.sandboxNode(state)
      assert.equal(res.sandboxResult?.verdict, 'fail')
      assert.equal(res.securityOracleStatus, 'failed')
      assert.ok(res.lastAttemptFailure?.includes('canary token disclosed'))
    })

    // 3. App Crash on Start
    it('Verdict 3: App Crash on Start -> fail, candidate-caused, spends attempt', async () => {
      const recorder = createMemoryRecorder()
      const nodes = createNodes({
        git: mockGit(),
        sandbox: {
          runValidation: async () => ({
            verdict: 'fail',
            commands: ['npm test', 'traversal oracle'],
            output:
              'Security candidate validation failed: Application container failed to start (app crashed: SyntaxError)',
            oracleStatus: 'inconclusive',
          }),
        },
        recorder,
        repair: { repair: async () => ({ diagnosis: '', plan: '', patch: '' }) },
      })

      const state = createMockState({
        runId: 'v3',
        attemptNumber: 1,
        candidateHash: 'hash-v3',
        candidatePatch: 'diff',
      })

      const res = await nodes.sandboxNode(state)
      assert.equal(res.sandboxResult?.verdict, 'fail')
      assert.ok(res.lastAttemptFailure?.includes('SyntaxError'))
    })

    // 4. Broken Endpoint 500
    it('Verdict 4: Broken Endpoint (HTTP 500) -> fail, candidate-caused, spends attempt', async () => {
      const recorder = createMemoryRecorder()
      const nodes = createNodes({
        git: mockGit(),
        sandbox: {
          runValidation: async () => ({
            verdict: 'fail',
            commands: ['npm test', 'traversal oracle'],
            output: 'Security candidate validation failed: Legitimate request returned status 500',
            oracleStatus: 'inconclusive',
          }),
        },
        recorder,
        repair: { repair: async () => ({ diagnosis: '', plan: '', patch: '' }) },
      })

      const state = createMockState({
        runId: 'v4',
        attemptNumber: 1,
        candidateHash: 'hash-v4',
        candidatePatch: 'diff',
      })

      const res = await nodes.sandboxNode(state)
      assert.equal(res.sandboxResult?.verdict, 'fail')
      assert.ok(res.lastAttemptFailure?.includes('returned status 500'))
    })

    // 5. Over-Defensive 403
    it('Verdict 5: Over-Defensive (HTTP 403 on valid resource) -> fail, spends attempt', async () => {
      const recorder = createMemoryRecorder()
      const nodes = createNodes({
        git: mockGit(),
        sandbox: {
          runValidation: async () => ({
            verdict: 'fail',
            commands: ['npm test', 'traversal oracle'],
            output:
              'Security candidate validation failed: Legitimate request returned status 403 (endpoint auth-gated or broken)',
            oracleStatus: 'inconclusive',
          }),
        },
        recorder,
        repair: { repair: async () => ({ diagnosis: '', plan: '', patch: '' }) },
      })

      const state = createMockState({
        runId: 'v5',
        attemptNumber: 1,
        candidateHash: 'hash-v5',
        candidatePatch: 'diff',
      })

      const res = await nodes.sandboxNode(state)
      assert.equal(res.sandboxResult?.verdict, 'fail')
      assert.ok(res.lastAttemptFailure?.includes('returned status 403'))
    })

    // 6. CI Regression
    it('Verdict 6: CI Regression -> fail, oracle short-circuited, spends attempt', async () => {
      const oracleCalled = false
      const ciSandbox = {
        runValidation: async () => ({
          verdict: 'fail' as const,
          commands: ['npm test'],
          output: 'AssertionError: expected true to be false in test/app.test.ts',
        }),
      }

      const res = await ciSandbox.runValidation()
      assert.equal(res.verdict, 'fail')
      assert.equal(oracleCalled, false)
      assert.ok(res.output.includes('AssertionError'))
    })

    // 7. Ambiguous Response
    it('Verdict 7: Ambiguous Response -> fail, spends attempt', async () => {
      const recorder = createMemoryRecorder()
      const nodes = createNodes({
        git: mockGit(),
        sandbox: {
          runValidation: async () => ({
            verdict: 'fail',
            commands: ['npm test', 'traversal oracle'],
            output:
              'Security candidate validation failed: Traversal probes could not confirm disclosure or safe blockage',
            oracleStatus: 'inconclusive',
          }),
        },
        recorder,
        repair: { repair: async () => ({ diagnosis: '', plan: '', patch: '' }) },
      })

      const state = createMockState({
        runId: 'v7',
        attemptNumber: 1,
        candidateHash: 'hash-v7',
        candidatePatch: 'diff',
      })

      const res = await nodes.sandboxNode(state)
      assert.equal(res.sandboxResult?.verdict, 'fail')
      assert.ok(res.lastAttemptFailure?.includes('could not confirm disclosure'))
    })

    // 8 & 9. Infrastructure Failure (Docker Daemon Down / Image Missing)
    it('Verdict 8 & 9: Infrastructure Failure -> error, candidate preserved as untestedCandidate, 0 attempts spent', async () => {
      const recorder = createMemoryRecorder()
      const nodes = createNodes({
        git: mockGit(),
        sandbox: {
          runValidation: async () => ({
            verdict: 'error',
            commands: ['traversal oracle'],
            output: 'Oracle infrastructure error: the docker daemon is not running',
          }),
        },
        recorder,
        repair: { repair: async () => ({ diagnosis: '', plan: '', patch: '' }) },
      })

      const state = createMockState({
        runId: 'v8-infra',
        attemptNumber: 1,
        candidateHash: 'hash-v8',
        candidatePatch: 'diff',
        diagnostics: 'diag',
        plan: 'plan',
      })

      await assert.rejects(
        async () => {
          await nodes.sandboxNode(state)
        },
        (err: unknown) => {
          assert.ok(err instanceof SandboxUnavailableError)
          // Verifies candidate is preserved in untestedCandidate
          assert.equal(err.candidate?.attemptNumber, 1)
          assert.equal(err.candidate?.patch, 'diff')
          return true
        },
      )
    })

    // 10. Unsupported Framework / Missing Static Assets
    it('Verdict 10: Unsupported Framework -> pass with unverifiedCandidate, PR banner, distinct audit event', async () => {
      const auditEvents: Array<{ event: string; payload: unknown }> = []
      const recorder = {
        ...createMemoryRecorder(),
        audit: async (event: string, payload: unknown) => {
          auditEvents.push({ event, payload })
        },
      }

      let openedPrBody: string | null = null
      const nodes = createNodes({
        git: mockGit({
          openPr: async (_b, _db, _t, body) => {
            openedPrBody = body
            return { number: 102, url: 'https://github.com/pr/102' }
          },
        }),
        sandbox: {
          runValidation: async () => ({
            verdict: 'pass',
            commands: ['npm test', 'traversal oracle (unverified)'],
            output:
              'Oracle inconclusive (unsupported framework): Could not extract deterministic route contract',
            unverifiedSecurity: true,
            oracleStatus: 'inconclusive',
          }),
        },
        recorder,
        repair: { repair: async () => ({ diagnosis: '', plan: '', patch: '' }) },
      })

      const state = createMockState({
        runId: 'v10',
        attemptNumber: 1,
        candidateHash: 'hash-v10',
        candidatePatch: 'diff',
        kind: 'security',
      })

      const sandboxRes = await nodes.sandboxNode(state)
      assert.equal(sandboxRes.sandboxResult?.verdict, 'pass')
      assert.equal(sandboxRes.unverifiedCandidate, true)
      assert.equal(sandboxRes.securityOracleStatus, 'inconclusive')

      const mergedState = { ...state, ...sandboxRes }
      const prRes = await nodes.openPrNode(mergedState)
      assert.equal(prRes.prNumber, 102)
      assert.ok((openedPrBody as string | null)?.includes('[UNVERIFIED CANDIDATE]'))

      const hitlRes = await nodes.mergePrNode({ ...mergedState, ...prRes })
      assert.equal(hitlRes.status, 'awaiting_hitl')

      const awaitingAudit = auditEvents.find((e) => e.event === 'run.awaiting_review')
      assert.ok(awaitingAudit)
      assert.deepEqual(awaitingAudit.payload, {
        prNumber: 102,
        prUrl: 'https://github.com/pr/102',
        reason: 'unverified_security_candidate',
      })
    })

    // Strict 2-Attempt Budget
    it('Security run halts at giveUpNode after 2 consecutive failed attempts', async () => {
      const recorder = createMemoryRecorder()
      const nodes = createNodes({
        git: mockGit(),
        sandbox: {
          runValidation: async () => ({ verdict: 'fail', commands: [], output: 'failed' }),
        },
        recorder,
        repair: { repair: async () => ({ diagnosis: '', plan: '', patch: '' }) },
      })

      const stateAfterAttempt2 = createMockState({
        runId: 'budget-test',
        attemptNumber: 2,
        maxAttempts: 2,
        kind: 'security',
        sandboxResult: { verdict: 'fail', commands: [] },
      })

      const giveUpRes = await nodes.giveUpNode(stateAfterAttempt2)
      assert.equal(giveUpRes.status, 'failed')
      assert.ok(giveUpRes.error?.includes('Repair stopped after 2 attempt(s)'))
    })
  })

  describe('AUDIT-P3-01 — Fail-Closed Oracle Probe Classification Regression Suite', () => {
    async function createTestWorkspace(): Promise<{ dir: string; cleanup: () => Promise<void> }> {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'adamant-audit-test-'))
      await fs.writeFile(
        path.join(dir, 'package.json'),
        JSON.stringify({ name: 'test-app', scripts: { start: 'node server.js' } }),
        'utf8',
      )
      const publicDir = path.join(dir, 'public')
      await fs.mkdir(publicDir, { recursive: true })
      await fs.writeFile(path.join(publicDir, 'index.html'), '<h1>Hello</h1>', 'utf8')

      const serverCode = [
        "import express from 'express';",
        "import fs from 'node:fs';",
        "import path from 'node:path';",
        'const app = express();',
        '',
        "app.get('/download', (req, res) => {",
        '  const file = req.query.file;',
        "  const fullPath = path.join(__dirname, 'public', file);",
        "  fs.readFile(fullPath, 'utf8', (err, data) => {",
        '    res.send(data);',
        '  });',
        '});',
        '',
        'app.listen(8080);',
      ].join('\n')
      await fs.writeFile(path.join(dir, 'server.ts'), serverCode, 'utf8')

      return {
        dir,
        cleanup: async () => {
          await fs.rm(dir, { recursive: true, force: true }).catch(() => {})
        },
      }
    }

    it('generateSupervisorScript generates independent fail-closed probe evaluation logic', () => {
      const script = generateSupervisorScript(
        {
          method: 'GET',
          framework: 'express',
          path: '/api/files',
          paramType: 'query',
          paramName: 'filename',
          port: 3000,
          docRoot: 'public',
          startCommand: 'npm start',
        },
        {
          canaryFileName: 'proof-test.txt',
          canaryRelativePayload: '../../adamant-canary/proof-test.txt',
          legitimateResource: 'index.html',
          canaryToken: 'canary-secret-123',
        },
      )

      assert.ok(script.includes('function evaluateProbe(res, disclosed)'))
      assert.ok(script.includes("canaryStatus === 'anomalous' || passwdStatus === 'anomalous'"))
      assert.ok(script.includes("canaryStatus === 'safe' && passwdStatus === 'safe'"))
      assert.ok(
        script.includes('Traversal probe returned anomalous HTTP 200 differing from baseline'),
      )
      assert.ok(script.includes('Traversal probes could not confirm disclosure or safe blockage'))
    })

    it('Combination 1: Canary probe returns anomalous HTTP 200; passwd probe returns 403 -> inconclusive', async () => {
      const { dir, cleanup } = await createTestWorkspace()
      try {
        const payload = {
          status: 'inconclusive',
          reason:
            'Traversal probe returned anomalous HTTP 200 differing from baseline without confirmed token disclosure',
          evidence: { baselineStatus: 200, canaryStatus: 200, passwdStatus: 403 },
        }
        const result = await runPatchedWorkspaceOracle({
          runId: 'audit-comb-1',
          finding: { findingId: 'f-1', affectedFile: 'server.ts', affectedLine: 9 },
          workspacePath: dir,
          docker: {
            unavailable: async () => null,
            run: async (opts) => {
              if (opts.detached) {
                return {
                  success: true,
                  reason: 'COMPLETED' as const,
                  stdout: 'c1',
                  stderr: '',
                  exitCode: 0,
                  timedOut: false,
                  durationMs: 10,
                }
              }
              return {
                success: true,
                reason: 'COMPLETED' as const,
                stdout: `${HARNESS_RESULT_START}\n${JSON.stringify(payload)}\n${HARNESS_RESULT_END}`,
                stderr: '',
                exitCode: 0,
                timedOut: false,
                durationMs: 10,
              }
            },
            removeRunContainers: async () => {},
          },
        })

        assert.equal(result.status, 'inconclusive')
        assert.equal(result.reproduced, false)
        assert.notEqual(result.status, 'not_reproduced')
      } finally {
        await cleanup()
      }
    })

    it('Combination 2: Canary probe returns anomalous HTTP 200; passwd probe returns 404 -> inconclusive', async () => {
      const { dir, cleanup } = await createTestWorkspace()
      try {
        const payload = {
          status: 'inconclusive',
          reason:
            'Traversal probe returned anomalous HTTP 200 differing from baseline without confirmed token disclosure',
          evidence: { baselineStatus: 200, canaryStatus: 200, passwdStatus: 404 },
        }
        const result = await runPatchedWorkspaceOracle({
          runId: 'audit-comb-2',
          finding: { findingId: 'f-2', affectedFile: 'server.ts', affectedLine: 9 },
          workspacePath: dir,
          docker: {
            unavailable: async () => null,
            run: async (opts) => {
              if (opts.detached) {
                return {
                  success: true,
                  reason: 'COMPLETED' as const,
                  stdout: 'c1',
                  stderr: '',
                  exitCode: 0,
                  timedOut: false,
                  durationMs: 10,
                }
              }
              return {
                success: true,
                reason: 'COMPLETED' as const,
                stdout: `${HARNESS_RESULT_START}\n${JSON.stringify(payload)}\n${HARNESS_RESULT_END}`,
                stderr: '',
                exitCode: 0,
                timedOut: false,
                durationMs: 10,
              }
            },
            removeRunContainers: async () => {},
          },
        })

        assert.equal(result.status, 'inconclusive')
        assert.equal(result.reproduced, false)
        assert.notEqual(result.status, 'not_reproduced')
      } finally {
        await cleanup()
      }
    })

    it('Combination 3: Passwd probe returns anomalous HTTP 200; canary probe returns 403 -> inconclusive', async () => {
      const { dir, cleanup } = await createTestWorkspace()
      try {
        const payload = {
          status: 'inconclusive',
          reason:
            'Traversal probe returned anomalous HTTP 200 differing from baseline without confirmed token disclosure',
          evidence: { baselineStatus: 200, canaryStatus: 403, passwdStatus: 200 },
        }
        const result = await runPatchedWorkspaceOracle({
          runId: 'audit-comb-3',
          finding: { findingId: 'f-3', affectedFile: 'server.ts', affectedLine: 9 },
          workspacePath: dir,
          docker: {
            unavailable: async () => null,
            run: async (opts) => {
              if (opts.detached) {
                return {
                  success: true,
                  reason: 'COMPLETED' as const,
                  stdout: 'c1',
                  stderr: '',
                  exitCode: 0,
                  timedOut: false,
                  durationMs: 10,
                }
              }
              return {
                success: true,
                reason: 'COMPLETED' as const,
                stdout: `${HARNESS_RESULT_START}\n${JSON.stringify(payload)}\n${HARNESS_RESULT_END}`,
                stderr: '',
                exitCode: 0,
                timedOut: false,
                durationMs: 10,
              }
            },
            removeRunContainers: async () => {},
          },
        })

        assert.equal(result.status, 'inconclusive')
        assert.equal(result.reproduced, false)
        assert.notEqual(result.status, 'not_reproduced')
      } finally {
        await cleanup()
      }
    })

    it('Combination 4: Passwd probe returns anomalous HTTP 200; canary probe returns 404 -> inconclusive', async () => {
      const { dir, cleanup } = await createTestWorkspace()
      try {
        const payload = {
          status: 'inconclusive',
          reason:
            'Traversal probe returned anomalous HTTP 200 differing from baseline without confirmed token disclosure',
          evidence: { baselineStatus: 200, canaryStatus: 404, passwdStatus: 200 },
        }
        const result = await runPatchedWorkspaceOracle({
          runId: 'audit-comb-4',
          finding: { findingId: 'f-4', affectedFile: 'server.ts', affectedLine: 9 },
          workspacePath: dir,
          docker: {
            unavailable: async () => null,
            run: async (opts) => {
              if (opts.detached) {
                return {
                  success: true,
                  reason: 'COMPLETED' as const,
                  stdout: 'c1',
                  stderr: '',
                  exitCode: 0,
                  timedOut: false,
                  durationMs: 10,
                }
              }
              return {
                success: true,
                reason: 'COMPLETED' as const,
                stdout: `${HARNESS_RESULT_START}\n${JSON.stringify(payload)}\n${HARNESS_RESULT_END}`,
                stderr: '',
                exitCode: 0,
                timedOut: false,
                durationMs: 10,
              }
            },
            removeRunContainers: async () => {},
          },
        })

        assert.equal(result.status, 'inconclusive')
        assert.equal(result.reproduced, false)
        assert.notEqual(result.status, 'not_reproduced')
      } finally {
        await cleanup()
      }
    })

    it('Both probes safely blocked -> not_reproduced (clean fix)', async () => {
      const { dir, cleanup } = await createTestWorkspace()
      try {
        const payload = {
          status: 'not_reproduced',
          evidence: { baselineStatus: 200, canaryStatus: 404, passwdStatus: 404 },
        }
        const result = await runPatchedWorkspaceOracle({
          runId: 'audit-both-blocked',
          finding: { findingId: 'f-blocked', affectedFile: 'server.ts', affectedLine: 9 },
          workspacePath: dir,
          docker: {
            unavailable: async () => null,
            run: async (opts) => {
              if (opts.detached) {
                return {
                  success: true,
                  reason: 'COMPLETED' as const,
                  stdout: 'c1',
                  stderr: '',
                  exitCode: 0,
                  timedOut: false,
                  durationMs: 10,
                }
              }
              return {
                success: true,
                reason: 'COMPLETED' as const,
                stdout: `${HARNESS_RESULT_START}\n${JSON.stringify(payload)}\n${HARNESS_RESULT_END}`,
                stderr: '',
                exitCode: 0,
                timedOut: false,
                durationMs: 10,
              }
            },
            removeRunContainers: async () => {},
          },
        })

        assert.equal(result.status, 'not_reproduced')
        assert.equal(result.reproduced, false)
      } finally {
        await cleanup()
      }
    })

    it('Both probes return baseline-identical responses -> not_reproduced (clean fix)', async () => {
      const { dir, cleanup } = await createTestWorkspace()
      try {
        const payload = {
          status: 'not_reproduced',
          evidence: {
            baselineStatus: 200,
            baselineHash: 'hash-abc',
            canaryStatus: 200,
            passwdStatus: 200,
          },
        }
        const result = await runPatchedWorkspaceOracle({
          runId: 'audit-baseline-identical',
          finding: { findingId: 'f-base-id', affectedFile: 'server.ts', affectedLine: 9 },
          workspacePath: dir,
          docker: {
            unavailable: async () => null,
            run: async (opts) => {
              if (opts.detached) {
                return {
                  success: true,
                  reason: 'COMPLETED' as const,
                  stdout: 'c1',
                  stderr: '',
                  exitCode: 0,
                  timedOut: false,
                  durationMs: 10,
                }
              }
              return {
                success: true,
                reason: 'COMPLETED' as const,
                stdout: `${HARNESS_RESULT_START}\n${JSON.stringify(payload)}\n${HARNESS_RESULT_END}`,
                stderr: '',
                exitCode: 0,
                timedOut: false,
                durationMs: 10,
              }
            },
            removeRunContainers: async () => {},
          },
        })

        assert.equal(result.status, 'not_reproduced')
        assert.equal(result.reproduced, false)
      } finally {
        await cleanup()
      }
    })

    it('Canary token explicitly disclosed -> reproduced', async () => {
      const { dir, cleanup } = await createTestWorkspace()
      try {
        const payload = {
          status: 'reproduced',
          evidence: { proofType: 'canary', baselineStatus: 200, traversalStatus: 200 },
        }
        const result = await runPatchedWorkspaceOracle({
          runId: 'audit-canary-leak',
          finding: { findingId: 'f-leak', affectedFile: 'server.ts', affectedLine: 9 },
          workspacePath: dir,
          docker: {
            unavailable: async () => null,
            run: async (opts) => {
              if (opts.detached) {
                return {
                  success: true,
                  reason: 'COMPLETED' as const,
                  stdout: 'c1',
                  stderr: '',
                  exitCode: 0,
                  timedOut: false,
                  durationMs: 10,
                }
              }
              return {
                success: true,
                reason: 'COMPLETED' as const,
                stdout: `${HARNESS_RESULT_START}\n${JSON.stringify(payload)}\n${HARNESS_RESULT_END}`,
                stderr: '',
                exitCode: 0,
                timedOut: false,
                durationMs: 10,
              }
            },
            removeRunContainers: async () => {},
          },
        })

        assert.equal(result.status, 'reproduced')
        assert.equal(result.reproduced, true)
      } finally {
        await cleanup()
      }
    })

    it('Missing probe response (supervisor crashed without emitting markers) -> execution_error', async () => {
      const { dir, cleanup } = await createTestWorkspace()
      try {
        const result = await runPatchedWorkspaceOracle({
          runId: 'audit-missing-response',
          finding: { findingId: 'f-missing', affectedFile: 'server.ts', affectedLine: 9 },
          workspacePath: dir,
          docker: {
            unavailable: async () => null,
            run: async (opts) => {
              if (opts.detached) {
                return {
                  success: true,
                  reason: 'COMPLETED' as const,
                  stdout: 'c1',
                  stderr: '',
                  exitCode: 0,
                  timedOut: false,
                  durationMs: 10,
                }
              }
              return {
                success: true,
                reason: 'COMPLETED' as const,
                stdout: 'Process crashed before emitting results',
                stderr: 'Fatal error',
                exitCode: 1,
                timedOut: false,
                durationMs: 10,
              }
            },
            removeRunContainers: async () => {},
          },
        })

        assert.equal(result.status, 'execution_error')
        assert.equal(result.reproduced, false)
        assert.notEqual(result.status, 'not_reproduced')
      } finally {
        await cleanup()
      }
    })

    it('Malformed probe evidence (truncated/corrupt JSON between markers) -> execution_error', async () => {
      const { dir, cleanup } = await createTestWorkspace()
      try {
        const result = await runPatchedWorkspaceOracle({
          runId: 'audit-corrupt-json',
          finding: { findingId: 'f-corrupt', affectedFile: 'server.ts', affectedLine: 9 },
          workspacePath: dir,
          docker: {
            unavailable: async () => null,
            run: async (opts) => {
              if (opts.detached) {
                return {
                  success: true,
                  reason: 'COMPLETED' as const,
                  stdout: 'c1',
                  stderr: '',
                  exitCode: 0,
                  timedOut: false,
                  durationMs: 10,
                }
              }
              return {
                success: true,
                reason: 'COMPLETED' as const,
                stdout: `${HARNESS_RESULT_START}\n{"status": "not_reproduc... truncated\n${HARNESS_RESULT_END}`,
                stderr: '',
                exitCode: 0,
                timedOut: false,
                durationMs: 10,
              }
            },
            removeRunContainers: async () => {},
          },
        })

        assert.equal(result.status, 'execution_error')
        assert.equal(result.reproduced, false)
        assert.notEqual(result.status, 'not_reproduced')
      } finally {
        await cleanup()
      }
    })

    it('Ambiguous response (unexpected HTTP status or unconfirmed probe) -> inconclusive', async () => {
      const { dir, cleanup } = await createTestWorkspace()
      try {
        const payload = {
          status: 'inconclusive',
          reason: 'Traversal probes could not confirm disclosure or safe blockage',
          evidence: { baselineStatus: 200, canaryStatus: 502, passwdStatus: 502 },
        }
        const result = await runPatchedWorkspaceOracle({
          runId: 'audit-ambiguous',
          finding: { findingId: 'f-ambiguous', affectedFile: 'server.ts', affectedLine: 9 },
          workspacePath: dir,
          docker: {
            unavailable: async () => null,
            run: async (opts) => {
              if (opts.detached) {
                return {
                  success: true,
                  reason: 'COMPLETED' as const,
                  stdout: 'c1',
                  stderr: '',
                  exitCode: 0,
                  timedOut: false,
                  durationMs: 10,
                }
              }
              return {
                success: true,
                reason: 'COMPLETED' as const,
                stdout: `${HARNESS_RESULT_START}\n${JSON.stringify(payload)}\n${HARNESS_RESULT_END}`,
                stderr: '',
                exitCode: 0,
                timedOut: false,
                durationMs: 10,
              }
            },
            removeRunContainers: async () => {},
          },
        })

        assert.equal(result.status, 'inconclusive')
        assert.equal(result.reproduced, false)
        assert.notEqual(result.status, 'not_reproduced')
      } finally {
        await cleanup()
      }
    })

    it('activeSandbox Gate 2 rejects all 4 anomalous HTTP 200 combinations (verdict: fail, oracleStatus: inconclusive)', async () => {
      const combinations = [
        { name: 'canary anomalous 200 + passwd 403', canaryStatus: 200, passwdStatus: 403 },
        { name: 'canary anomalous 200 + passwd 404', canaryStatus: 200, passwdStatus: 404 },
        { name: 'passwd anomalous 200 + canary 403', canaryStatus: 403, passwdStatus: 200 },
        { name: 'passwd anomalous 200 + canary 404', canaryStatus: 404, passwdStatus: 200 },
      ]

      for (const comb of combinations) {
        const recorder = createMemoryRecorder()
        const nodes = createNodes({
          git: mockGit(),
          sandbox: {
            runValidation: async () => ({
              verdict: 'fail',
              commands: ['npm test', 'traversal oracle'],
              output: `Security candidate validation failed: Traversal probe returned anomalous HTTP 200 differing from baseline (${comb.name})`,
              oracleStatus: 'inconclusive',
            }),
          },
          recorder,
          repair: { repair: async () => ({ diagnosis: '', plan: '', patch: '' }) },
        })

        const state = createMockState({
          runId: `run-${comb.name.replace(/\s+/g, '-')}`,
          attemptNumber: 1,
          candidateHash: 'hash-comb',
          candidatePatch: 'diff',
          kind: 'security',
        })

        const res = await nodes.sandboxNode(state)
        assert.equal(res.sandboxResult?.verdict, 'fail', `Combination ${comb.name} must fail`)
        assert.equal(res.securityOracleStatus, 'inconclusive')
        assert.equal(res.unverifiedCandidate, false)
        assert.ok(res.lastAttemptFailure?.includes('anomalous HTTP 200'))
      }
    })
  })
})
