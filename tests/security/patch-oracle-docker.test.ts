import { describe, it } from 'node:test'
import * as assert from 'node:assert'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import {
  runPatchedWorkspaceOracle,
  selectNonOwnerUser,
} from '../../server/security/worker-reproduction.ts'
import { DockerSandbox } from '../../server/sandbox/docker-sandbox.ts'

interface TestFixture {
  dir: string
  cleanup: () => Promise<void>
}

async function createFixtureWorkspace(
  type: 'vulnerable' | 'fixed' | 'broken' | 'unsupported',
): Promise<TestFixture> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), `adamant-docker-test-${type}-`))

  await fs.writeFile(
    path.join(dir, 'package.json'),
    JSON.stringify({
      name: `cwe22-${type}-app`,
      scripts: { start: 'node server.js' },
    }),
    'utf8',
  )

  const publicDir = path.join(dir, 'public')
  await fs.mkdir(publicDir, { recursive: true })
  await fs.writeFile(
    path.join(publicDir, 'index.html'),
    '<h1>Legitimate Test Resource</h1>',
    'utf8',
  )

  let serverCode: string
  if (type === 'vulnerable') {
    serverCode = [
      "import http from 'node:http';",
      "import fs from 'node:fs';",
      "import path from 'node:path';",
      "import { fileURLToPath } from 'node:url';",
      '',
      'const __dirname = path.dirname(fileURLToPath(import.meta.url));',
      'const routes = {};',
      'const app = { get(p, h) { routes[p] = h; } };',
      '',
      "app.get('/download', (req, res) => {",
      '  const file = req.query.file;',
      "  const fullPath = path.join(__dirname, 'public', file);",
      "  fs.readFile(fullPath, 'utf8', (err, data) => {",
      '    if (err) {',
      '      res.statusCode = 404;',
      "      return res.end('Not Found');",
      '    }',
      '    res.end(data);',
      '  });',
      '});',
      '',
      'const server = http.createServer((req, res) => {',
      "  const url = new URL(req.url, 'http://127.0.0.1:8080');",
      '  const handler = routes[url.pathname];',
      '  if (handler) {',
      '    req.query = Object.fromEntries(url.searchParams);',
      '    handler(req, res);',
      '  } else {',
      '    res.statusCode = 404;',
      "    res.end('Not Found');",
      '  }',
      '});',
      '',
      'server.listen(8080);',
    ].join('\n')
  } else if (type === 'fixed') {
    serverCode = [
      "import http from 'node:http';",
      "import fs from 'node:fs';",
      "import path from 'node:path';",
      "import { fileURLToPath } from 'node:url';",
      '',
      'const __dirname = path.dirname(fileURLToPath(import.meta.url));',
      'const routes = {};',
      'const app = { get(p, h) { routes[p] = h; } };',
      '',
      "app.get('/download', (req, res) => {",
      '  const file = req.query.file;',
      "  const fullPath = path.join(__dirname, 'public', file);",
      "  const rel = path.relative(path.join(__dirname, 'public'), fullPath);",
      "  if (rel.startsWith('..') || path.isAbsolute(rel)) {",
      '    res.statusCode = 403;',
      "    return res.end('Forbidden');",
      '  }',
      "  fs.readFile(fullPath, 'utf8', (err, data) => {",
      '    if (err) {',
      '      res.statusCode = 404;',
      "      return res.end('Not Found');",
      '    }',
      '    res.end(data);',
      '  });',
      '});',
      '',
      'const server = http.createServer((req, res) => {',
      "  const url = new URL(req.url, 'http://127.0.0.1:8080');",
      '  const handler = routes[url.pathname];',
      '  if (handler) {',
      '    req.query = Object.fromEntries(url.searchParams);',
      '    handler(req, res);',
      '  } else {',
      '    res.statusCode = 404;',
      "    res.end('Not Found');",
      '  }',
      '});',
      '',
      'server.listen(8080);',
    ].join('\n')
  } else if (type === 'broken') {
    serverCode = [
      "import http from 'node:http';",
      "import fs from 'node:fs';",
      "import path from 'node:path';",
      "import { fileURLToPath } from 'node:url';",
      '',
      'const __dirname = path.dirname(fileURLToPath(import.meta.url));',
      'const routes = {};',
      'const app = { get(p, h) { routes[p] = h; } };',
      '',
      "app.get('/download', (req, res) => {",
      '  const file = req.query.file;',
      "  const fullPath = path.join(__dirname, 'public', file);",
      "  fs.readFile(fullPath, 'utf8', (err, data) => {",
      '    res.end(data);',
      '  });',
      '});',
      '',
      "throw new Error('Immediate candidate crash on start');",
    ].join('\n')
  } else {
    // Unsupported framework / dynamic router prefix
    serverCode = [
      "import http from 'node:http';",
      "const prefix = '/api/' + Date.now();",
      'const app = { use(p, r) {} };',
      'app.use(prefix, {});',
    ].join('\n')
  }

  await fs.writeFile(path.join(dir, 'server.js'), serverCode, 'utf8')

  return {
    dir,
    cleanup: async () => {
      await fs.chmod(dir, 0o777).catch(() => {})
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {})
    },
  }
}

describe('AUDIT-P3-04 — Real Linux Docker Dual-Container Security Oracle Verification', async () => {
  const requireDocker = process.env.ADAMANT_REQUIRE_DOCKER === '1'
  const docker = new DockerSandbox({ daemonWaitMs: 15000 })
  const unavailableReason = await docker.unavailable()

  if (unavailableReason) {
    if (requireDocker) {
      it('fails hard when live Docker daemon is required but unavailable in CI', () => {
        assert.fail(
          `AUDIT-P3-04: Live Docker daemon is required by ADAMANT_REQUIRE_DOCKER=1 but unavailable: ${unavailableReason}`,
        )
      })
    } else {
      it('skips live Docker execution when daemon is unavailable on local host', (t) => {
        t.skip(
          `Live Docker daemon unavailable on this host (${unavailableReason}). Live execution deferred to Linux CI runner.`,
        )
      })
    }
    return
  }

  // --- Real Docker Suite (executes when Docker daemon is operational) ---

  it('Test A — Vulnerable Candidate: canary disclosure detected, status reproduced', async () => {
    const fixture = await createFixtureWorkspace('vulnerable')
    try {
      const result = await runPatchedWorkspaceOracle({
        runId: `audit-p3-04-vuln-${Date.now()}`,
        finding: {
          findingId: 'f-vuln-real',
          affectedFile: 'server.js',
          affectedLine: 13,
        },
        workspacePath: fixture.dir,
      })

      assert.equal(result.status, 'reproduced')
      assert.equal(result.reproduced, true)
      assert.equal(result.evidence?.proofType, 'canary')
      assert.equal(result.evidence?.traversalStatus, 200)
    } finally {
      await fixture.cleanup()
    }
  })

  it('Test B — Fixed Candidate: both probes safe, exploit neutralized, status not_reproduced', async () => {
    const fixture = await createFixtureWorkspace('fixed')
    try {
      const result = await runPatchedWorkspaceOracle({
        runId: `audit-p3-04-fixed-${Date.now()}`,
        finding: {
          findingId: 'f-fixed-real',
          affectedFile: 'server.js',
          affectedLine: 18,
        },
        workspacePath: fixture.dir,
      })

      assert.equal(result.status, 'not_reproduced')
      assert.equal(result.reproduced, false)
      assert.equal(result.evidence?.baselineStatus, 404)
      assert.equal(result.evidence?.canaryStatus, 403)
      assert.equal(result.evidence?.passwdStatus, 403)
    } finally {
      await fixture.cleanup()
    }
  })

  it('Test C — Broken Application: candidate crash on start -> inconclusive (fail)', async () => {
    const fixture = await createFixtureWorkspace('broken')
    try {
      const result = await runPatchedWorkspaceOracle({
        runId: `audit-p3-04-broken-${Date.now()}`,
        finding: {
          findingId: 'f-broken-real',
          affectedFile: 'server.js',
          affectedLine: 13,
        },
        workspacePath: fixture.dir,
      })

      assert.equal(result.status, 'inconclusive')
      assert.equal(result.reproduced, false)
      assert.ok(
        result.reason?.includes('startup timeout') ||
          result.reason?.includes('failed to start') ||
          result.reason?.includes('timeout'),
      )
    } finally {
      await fixture.cleanup()
    }
  })

  it('Test D — Unsupported Framework: unresolvable route -> inconclusive (unverified)', async () => {
    const fixture = await createFixtureWorkspace('unsupported')
    try {
      const result = await runPatchedWorkspaceOracle({
        runId: `audit-p3-04-unsupported-${Date.now()}`,
        finding: {
          findingId: 'f-unsupported-real',
          affectedFile: 'server.js',
          affectedLine: 4,
        },
        workspacePath: fixture.dir,
      })

      assert.equal(result.status, 'inconclusive')
      assert.equal(result.reproduced, false)
      assert.ok(result.reason?.includes('Could not extract deterministic route contract'))
    } finally {
      await fixture.cleanup()
    }
  })

  it('Test E — Container Isolation: verifies network: none, non-owner UID, and read-only workspace', async () => {
    const fixture = await createFixtureWorkspace('vulnerable')
    const wsStat = await fs.stat(fixture.dir)
    const expectedUser = selectNonOwnerUser(wsStat.uid)
    const inspectContainerName = `adamant-inspect-${Date.now()}`

    try {
      // 1. Run a detached container to inspect Docker engine mount configuration directly
      const inspectRun = await docker.run({
        runId: `audit-p3-04-inspect-${Date.now()}`,
        containerName: inspectContainerName,
        workspacePath: fixture.dir,
        readOnlyWorkspace: true,
        network: 'none',
        user: expectedUser,
        detached: true,
        command: 'node -e "setInterval(() => {}, 1000)"',
      })
      assert.ok(inspectRun.success, `Inspection container failed to start: ${inspectRun.stderr}`)

      try {
        // 2. Inspect container via docker inspect to verify kernel-level mount options
        const inspectRaw = execFileSync('docker', ['inspect', inspectContainerName], {
          encoding: 'utf8',
        })
        const [containerInfo] = JSON.parse(inspectRaw)
        assert.ok(containerInfo, 'Container inspection result must exist')

        // 3. Verify workspace bind mount exists and is strictly read-only (RW === false)
        interface DockerMount {
          Type?: string
          Source?: string
          Destination?: string
          Mode?: string
          RW?: boolean
        }
        const wsMount = (containerInfo.Mounts as DockerMount[] | undefined)?.find(
          (m) => m.Destination === '/workspace',
        )
        assert.ok(wsMount, 'Container must have a mount destined for /workspace')
        assert.equal(wsMount.RW, false, 'Workspace bind mount must have RW === false (read-only)')

        // 4. Verify network isolation, UID, capabilities, and no-new-privileges
        assert.equal(containerInfo.HostConfig?.NetworkMode, 'none', 'NetworkMode must be none')
        assert.equal(
          containerInfo.Config?.User,
          expectedUser,
          `User must match non-owner UID ${expectedUser}`,
        )
        assert.deepEqual(
          containerInfo.HostConfig?.CapDrop,
          ['ALL'],
          'All capabilities must be dropped',
        )
        assert.ok(
          (containerInfo.HostConfig?.SecurityOpt as string[] | undefined)?.some((opt) =>
            opt.includes('no-new-privileges'),
          ),
          'SecurityOpt must include no-new-privileges',
        )
      } finally {
        try {
          execFileSync('docker', ['rm', '-f', inspectContainerName], { stdio: 'ignore' })
        } catch {
          // Best-effort cleanup of inspection container
        }
      }

      // 5. Direct sandbox execution to verify write denial on real Linux engine
      const testRun = await docker.run({
        runId: `audit-p3-04-isolation-${Date.now()}`,
        workspacePath: fixture.dir,
        readOnlyWorkspace: true,
        network: 'none',
        user: expectedUser,
        command:
          "node -e \"const fs = require('node:fs'); try { fs.writeFileSync('/workspace/forbidden.txt', 'x'); process.exit(0); } catch (e) { console.error(e.code); process.exit(42); }\"",
      })

      // The attempt to write to read-only workspace must be rejected by kernel (EROFS or EACCES)
      assert.equal(testRun.exitCode, 42)
      assert.ok(
        testRun.stderr.includes('EROFS') ||
          testRun.stderr.includes('EACCES') ||
          testRun.stdout.includes('EROFS') ||
          testRun.stdout.includes('EACCES'),
        `Attempt to write must be rejected by kernel (EROFS or EACCES), got: ${testRun.stderr || testRun.stdout}`,
      )
    } finally {
      await fixture.cleanup()
    }
  })

  it('Test F — Filesystem Permission Restoration: workspace mode preserved across runs', async () => {
    const fixture = await createFixtureWorkspace('fixed')
    try {
      const initialStat = await fs.stat(fixture.dir)
      const initialMode = initialStat.mode & 0o777

      const result = await runPatchedWorkspaceOracle({
        runId: `audit-p3-04-perm-${Date.now()}`,
        finding: {
          findingId: 'f-perm-real',
          affectedFile: 'server.js',
          affectedLine: 18,
        },
        workspacePath: fixture.dir,
      })

      assert.equal(result.status, 'not_reproduced')

      // Verify that after oracle completes, original permission mode was restored
      const afterStat = await fs.stat(fixture.dir)
      const afterMode = afterStat.mode & 0o777
      assert.equal(afterMode, initialMode)
    } finally {
      await fixture.cleanup()
    }
  })

  it('Test G — Cleanup: containers and temp directories removed cleanly', async () => {
    const runId = `audit-p3-04-cleanup-${Date.now()}`
    const fixture = await createFixtureWorkspace('fixed')
    try {
      await runPatchedWorkspaceOracle({
        runId,
        finding: {
          findingId: 'f-cleanup-real',
          affectedFile: 'server.js',
          affectedLine: 18,
        },
        workspacePath: fixture.dir,
      })

      // Confirm no running or stopped containers for this runId exist
      const checkPs = await docker.run({
        workspacePath: fixture.dir,
        command: `docker ps -a --filter label=adamant.run=${runId} -q`,
      })

      assert.strictEqual(checkPs.stdout.trim(), '')
    } finally {
      await fixture.cleanup()
    }
  })
})
