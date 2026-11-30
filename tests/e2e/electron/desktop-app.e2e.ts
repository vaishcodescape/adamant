import { createServer, type Server } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron, expect, test } from 'playwright/test'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '../../..')

function startMockApiServer(): Promise<{ server: Server; url: string }> {
  return new Promise((resolvePromise) => {
    const server = createServer((req, res) => {
      const path = (req.url ?? '/').split('?')[0]
      res.setHeader('content-type', 'application/json')
      if (path === '/health') {
        res.end(JSON.stringify({ ok: true, db: 'ok' }))
        return
      }
      if (path === '/auth/me') {
        res.statusCode = 401
        res.end(JSON.stringify({ error: 'Unauthorized' }))
        return
      }
      if (path === '/settings') {
        res.end(JSON.stringify({ autoMerge: false }))
        return
      }
      if (path === '/runs' || path === '/repositories') {
        res.end(JSON.stringify([]))
        return
      }
      res.statusCode = 404
      res.end(JSON.stringify({ error: 'Not found' }))
    })
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      resolvePromise({ server, url: `http://127.0.0.1:${String(port)}` })
    })
  })
}

test.describe('Electron Desktop App Real Binary E2E', () => {
  test('launches securely, enforces contextIsolation/sandbox, renders Auth landing, and keeps keyboard focus reachable', async () => {
    const userDataDir = mkdtempSync(join(tmpdir(), 'adamant-e2e-userdata-'))
    const { server, url: apiUrl } = await startMockApiServer()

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

      const page = await app.firstWindow({ timeout: 30_000 })
      const pageErrors: string[] = []
      page.on('pageerror', (err) => pageErrors.push(err.message))

      await page.waitForSelector('[data-testid="auth-landing-page"]', { timeout: 25_000 })
      await expect(page.getByRole('heading', { name: /welcome to adamant/i })).toBeVisible()
      await expect(page.getByTestId('signin-button')).toBeVisible()

      // Security boundary check: contextBridge only, zero Node / ipcRenderer globals in renderer
      const bridgeAudit = await page.evaluate(() => {
        const w = globalThis as unknown as Record<string, unknown>
        return {
          hasBridge: typeof w.adamant === 'object' && w.adamant !== null,
          hasRequire: typeof w.require !== 'undefined',
          hasProcess: typeof w.process !== 'undefined',
          hasIpcRendererInBridge:
            typeof w.adamant === 'object' &&
            w.adamant !== null &&
            'ipcRenderer' in (w.adamant as Record<string, unknown>),
        }
      })
      expect(bridgeAudit).toEqual({
        hasBridge: true,
        hasRequire: false,
        hasProcess: false,
        hasIpcRendererInBridge: false,
      })

      // Responsive viewport check (narrow vs wide)
      await page.setViewportSize({ width: 900, height: 640 })
      await expect(page.getByTestId('signin-button')).toBeVisible()
      await page.setViewportSize({ width: 1280, height: 800 })
      await expect(page.getByTestId('signin-button')).toBeVisible()

      // Strict CSP check: script-src 'self' rejects inline script execution
      await expect(
        page.addScriptTag({ content: 'window.__adamantXssProbe = true' }),
      ).rejects.toThrow(/Content Security Policy/i)
      const xssProbe = await page.evaluate(
        () => (globalThis as unknown as Record<string, unknown>).__adamantXssProbe,
      )
      expect(xssProbe).toBeUndefined()

      // Keyboard focus & ARIA landmark checks in real Electron window
      await expect(page.locator('main')).toBeVisible()
      await page.keyboard.press('Tab')
      await expect(page.getByTestId('signin-button')).toBeFocused()

      expect(pageErrors).toEqual([])
    } finally {
      if (app) await app.close().catch(() => {})
      server.closeAllConnections()
      await new Promise<void>((r) => server.close(() => r()))
      rmSync(userDataDir, { recursive: true, force: true })
    }
  })
})
