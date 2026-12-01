import { createServer, type IncomingMessage, type Server } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron, expect, test } from 'playwright/test'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '../../..')
const SOURCE_SHA = '0123456789abcdef0123456789abcdef01234567'

interface RecordedRequests {
  hitlActions: Array<{ runId: string; action: unknown }>
  autoMergeUpdates: boolean[]
  loggedOut: boolean
}

function createMockRun(status: 'awaiting_hitl' | 'publishing' = 'awaiting_hitl') {
  const now = new Date().toISOString()
  return {
    id: 'run-e2e-001',
    repositoryId: 'repo-1',
    sourceSha: SOURCE_SHA,
    targetBranch: 'main',
    status,
    kind: 'ci' as const,
    version: 1,
    createdAt: now,
    updatedAt: now,
    sandboxVerdict: 'pass' as const,
    attempts: 1,
    prNumber: 42,
    prUrl: 'https://github.com/vaishcodescape/adamant/pull/42',
  }
}

function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolvePromise) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
        resolvePromise(
          typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {},
        )
      } catch {
        resolvePromise({})
      }
    })
  })
}

function startWorkflowMockApi(): Promise<{
  server: Server
  url: string
  recorded: RecordedRequests
}> {
  const recorded: RecordedRequests = {
    hitlActions: [],
    autoMergeUpdates: [],
    loggedOut: false,
  }
  let autoMerge = false
  let runStatus: 'awaiting_hitl' | 'publishing' = 'awaiting_hitl'

  return new Promise((resolvePromise) => {
    const server = createServer(async (req, res) => {
      const path = (req.url ?? '/').split('?')[0] ?? '/'
      const method = req.method ?? 'GET'

      if (path === '/activity') {
        res.writeHead(200, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-cache',
          connection: 'keep-alive',
        })
        res.write(': keepalive\n\n')
        return
      }

      res.setHeader('content-type', 'application/json')

      if (path === '/health') {
        res.end(JSON.stringify({ ok: true, db: 'ok' }))
        return
      }
      if (path === '/auth/github/cli/start' && method === 'POST') {
        res.end(
          JSON.stringify({
            loginId: 'login-e2e-1',
            pollSecret: 'poll-secret-1',
            userCode: 'E2E1-2345',
            beginPath: '/auth/github/cli/begin?loginId=login-e2e-1',
          }),
        )
        return
      }
      if (path === '/auth/github/cli/token' && method === 'POST') {
        res.end(JSON.stringify({ token: 'e2e_session_token_123' }))
        return
      }
      if (path === '/auth/me') {
        res.end(
          JSON.stringify({
            user: {
              id: 'user-e2e-1',
              username: 'chirag-v007',
              name: 'Chirag',
              email: null,
              providers: ['github'],
            },
          }),
        )
        return
      }
      if (path === '/auth/logout' && method === 'POST') {
        recorded.loggedOut = true
        res.end(JSON.stringify({ ok: true }))
        return
      }
      if (path === '/github/repositories') {
        res.end(
          JSON.stringify({
            repositories: [
              { id: 'repo-1', owner: 'vaishcodescape', name: 'adamant', defaultBranch: 'main' },
            ],
          }),
        )
        return
      }
      if (path === '/github/install') {
        res.end(JSON.stringify({ url: 'https://github.com/apps/adamant-ci/installations/new' }))
        return
      }
      if (path === '/runs' && method === 'GET') {
        const run = createMockRun(runStatus)
        res.end(JSON.stringify({ runs: [run], total: 1, limit: 50, offset: 0, hasMore: false }))
        return
      }
      if (path === '/runs/run-e2e-001' && method === 'GET') {
        const now = new Date().toISOString()
        const run = createMockRun(runStatus)
        res.end(
          JSON.stringify({
            run,
            auditEvents: [],
            sandboxResults: [
              { attempt: 1, verdict: 'pass', durationMs: 1200, createdAt: now, exitCode: 0 },
            ],
            prPublication: {
              number: 42,
              url: 'https://github.com/vaishcodescape/adamant/pull/42',
              headSha: SOURCE_SHA,
              body: 'Draft repair PR',
            },
            latestPatch: {
              diff: '--- a/src/fix.ts\n+++ b/src/fix.ts\n@@ -1 +1 @@\n-bad()\n+good()',
              truncated: false,
              files: [{ path: 'src/fix.ts', additions: 1, deletions: 1 }],
            },
          }),
        )
        return
      }
      if (path === '/runs/run-e2e-001/hitl' && method === 'POST') {
        const body = await readJsonBody(req)
        recorded.hitlActions.push({ runId: 'run-e2e-001', action: body.action })
        if (body.action === 'approve') runStatus = 'publishing'
        res.end(
          JSON.stringify({
            decisionId: 'dec-e2e-1',
            action: body.action ?? 'approve',
            runId: 'run-e2e-001',
          }),
        )
        return
      }
      if (path === '/settings' && method === 'GET') {
        res.end(JSON.stringify({ autoMerge }))
        return
      }
      if (path === '/settings' && method === 'PUT') {
        const body = await readJsonBody(req)
        if (typeof body.autoMerge === 'boolean') {
          autoMerge = body.autoMerge
          recorded.autoMergeUpdates.push(autoMerge)
        }
        res.end(JSON.stringify({ autoMerge }))
        return
      }

      res.statusCode = 404
      res.end(JSON.stringify({ error: 'Not found' }))
    })

    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      resolvePromise({ server, url: `http://127.0.0.1:${String(port)}`, recorded })
    })
  })
}

test.describe('Electron Desktop App End-to-End User Flows', () => {
  test('signs in, dismisses onboarding, navigates History -> Heal HITL approval, updates Settings, and signs out', async () => {
    const userDataDir = mkdtempSync(join(tmpdir(), 'adamant-e2e-flows-'))
    const { server, url: apiUrl, recorded } = await startWorkflowMockApi()

    const executablePath =
      process.platform === 'win32'
        ? resolve(repoRoot, 'node_modules/electron/dist/electron.exe')
        : resolve(repoRoot, 'node_modules/.bin/electron')

    let app: Awaited<ReturnType<typeof electron.launch>> | undefined
    try {
      const cleanEnv: Record<string, string> = {}
      for (const [k, v] of Object.entries(process.env)) {
        if (k !== 'ELECTRON_RUN_AS_NODE' && v !== undefined) {
          cleanEnv[k] = v
        }
      }

      app = await electron.launch({
        executablePath,
        cwd: repoRoot,
        args: ['.', `--user-data-dir=${userDataDir}`],
        env: {
          ...cleanEnv,
          ADAMANT_API_URL: apiUrl,
          ELECTRON_ENABLE_LOGGING: '1',
        },
        timeout: 45_000,
      })

      // Stub shell.openExternal in Electron main so CI/headless environments do not launch a browser
      await app.evaluate(({ shell }) => {
        shell.openExternal = async () => {}
      })

      const page = await app.firstWindow({ timeout: 30_000 })
      const pageErrors: string[] = []
      page.on('pageerror', (err) => pageErrors.push(err.message))

      // 1. Sign in via GitHub CLI flow
      await page.waitForSelector('[data-testid="signin-button"]', { timeout: 25_000 })
      await page.getByTestId('signin-button').click()

      // App transitions to signed-in home page once token polling resolves
      await page.waitForSelector('[data-testid="home-page"]', { timeout: 20_000 })

      // Dismiss onboarding tour if opened on fresh userDataDir
      const skipTour = page.getByRole('button', { name: 'Skip tutorial' }).first()
      if (await skipTour.isVisible({ timeout: 3_000 }).catch(() => false)) {
        await skipTour.click()
      }

      await expect(page.getByTestId('current-heals-section')).toBeVisible()

      // 2. Navigate to History and open the awaiting_hitl heal run
      await page.getByTestId('history-button').click()
      await expect(page.getByTestId('history-surface')).toBeVisible()
      await page
        .getByRole('button', { name: /vaishcodescape\/adamant/i })
        .first()
        .click()

      // Verify Heal Detail and HITL approval flow
      await expect(page.getByTestId('heal-surface')).toBeVisible()
      await expect(page.getByTestId('heal-supervision-panel')).toBeVisible()
      await page.getByRole('button', { name: 'Approve & Merge' }).click()
      await expect(page.getByTestId('hitl-approve-audit-context')).toBeVisible()
      await page.getByRole('dialog').getByRole('button', { name: 'Approve & Merge' }).click()

      await expect.poll(() => recorded.hitlActions.length, { timeout: 10_000 }).toBeGreaterThan(0)
      expect(recorded.hitlActions[0]).toEqual({ runId: 'run-e2e-001', action: 'approve' })

      // 3. Open Settings -> Merge mode -> toggle autoMerge switch -> verify PUT /settings
      await page.getByTestId('user-menu-trigger').click()
      await page.getByTestId('user-menu-app-settings').click()
      await expect(page.getByTestId('settings-sidebar-item-merge-mode')).toBeVisible()
      await page.getByTestId('settings-sidebar-item-merge-mode').click()

      const autoMergeSwitch = page.getByRole('switch')
      await expect(autoMergeSwitch).toBeVisible()
      await autoMergeSwitch.click()

      await expect
        .poll(() => recorded.autoMergeUpdates.includes(true), { timeout: 10_000 })
        .toBe(true)

      // 4. Verify Account section & Sign Out back to AuthLandingPage
      await page.getByTestId('settings-sidebar-item-account').click()
      await expect(page.getByTestId('settings-account-username')).toContainText('Chirag')
      await page.getByTestId('settings-account-sign-out').click()

      await page.waitForSelector('[data-testid="auth-landing-page"]', { timeout: 15_000 })
      expect(recorded.loggedOut).toBe(true)
      expect(pageErrors).toEqual([])
    } finally {
      if (app) await app.close().catch(() => {})
      server.closeAllConnections()
      await new Promise<void>((r) => server.close(() => r()))
      rmSync(userDataDir, { recursive: true, force: true })
    }
  })
})
