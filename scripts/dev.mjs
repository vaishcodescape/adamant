/**
 * Development orchestrator.
 *
 * Runs the whole app together: the API and the worker from server/ (each
 * restarted by Node's watch mode when its code changes), Vite's dev server for
 * the React renderer (with HMR), watch-mode bundles for the main and preload
 * processes, and an Electron instance that is relaunched whenever those bundles
 * change.
 *
 * Electron talks to the hosted API by default, and the local server is left
 * out. ADAMANT_API_URL=http://localhost:8787 runs the API and the worker here
 * instead, unless an API already answers there (one started by hand, say). The
 * worker needs DATABASE_URL, and ADAMANT_DEV_WORKER=off keeps it from syncing
 * GitHub and running heals.
 */
import { spawn } from 'node:child_process'
import { statSync, watch } from 'node:fs'
import path from 'node:path'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { styleText } from 'node:util'
import electronPath from 'electron'
import { build, createServer } from 'vite'

const root = fileURLToPath(new URL('..', import.meta.url))
const serverRoot = fileURLToPath(new URL('../server/', import.meta.url))
/** Where the API and the worker's own code lives; a change here restarts them. */
const SOURCE_ROOTS = [serverRoot, fileURLToPath(new URL('../packages/', import.meta.url))]
const IGNORED_SOURCE = /(^|[\\/])(node_modules|dist|\.git)([\\/]|$)/
const configFor = (dir) =>
  fileURLToPath(new URL(`../apps/desktop/vite.${dir}.config.mts`, import.meta.url))

// The API Electron is handed: the hosted one (main's own default, DEFAULT_API_URL in
// apps/desktop/src/main/api-url.mts) unless ADAMANT_API_URL names another, such as the local
// server's http://localhost:8787, which the OAuth redirect URIs in .env.example point at.
const HOSTED_API_URL = 'https://srv2150203.hstgr.cloud'
const apiUrl = new URL(process.env.ADAMANT_API_URL || HOSTED_API_URL)
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])
const API_START_TIMEOUT_MS = 20_000

/** The API and the worker, while they run. @type {import('node:child_process').ChildProcess[]} */
const services = []
/** The API's and the worker's source watchers. @type {import('node:fs').FSWatcher[]} */
const sourceWatchers = []
// A crash in this script must not leave the server holding its port.
process.on('exit', () => {
  for (const child of services) if (child.exitCode === null) child.kill()
})

/** @type {import('node:child_process').ChildProcess | null} */
let electronProcess = null
let shuttingDown = false
let restartTimer = null
// One relaunch at a time. Overlapping rebuilds would spawn a second Electron,
// which quits immediately on the single-instance lock, and that quit ends the
// whole dev session.
let restarting = false
let restartQueued = false

// Not awaited yet: the API boots while Vite and the bundles do.
const apiReady = startServer()

const server = await createServer({ configFile: configFor('renderer') })
await server.listen()

const devServerUrl = server.resolvedUrls?.local?.[0]
if (!devServerUrl) {
  throw new Error('Vite dev server started without a local URL')
}
server.config.logger.info('')
server.printUrls()

const watchers = await Promise.all([
  watchPackage('preload', scheduleRestart),
  watchPackage('main', scheduleRestart),
])

// Electron asks the API who is signed in as it opens, so it waits for an answer.
await apiReady
startElectron()

process.on('SIGINT', () => void shutdown(0))
process.on('SIGTERM', () => void shutdown(0))

/**
 * Starts the API, then the worker, from server/. Resolves once the API answers
 * its health check, or after API_START_TIMEOUT_MS, so a server that cannot boot
 * (Postgres down, say) still leaves the renderer to work on.
 */
async function startServer() {
  if (!LOOPBACK_HOSTS.has(apiUrl.hostname)) {
    log('api', `using ${apiUrl.origin}; set ADAMANT_API_URL=http://localhost:8787 to run it here`)
    return
  }
  if (await apiAnswers()) {
    log('api', `already running at ${apiUrl.origin}; leaving it and the worker alone`)
    return
  }

  // A second, not ten, for open streams to close when an edit restarts it: Electron reconnects.
  startService('api', 'api/index.ts', {
    PORT: apiUrl.port || '80',
    ADAMANT_API_SHUTDOWN_TIMEOUT_MS: '1000',
  })
  if (process.env.ADAMANT_DEV_WORKER === 'off') {
    log('worker', 'off (ADAMANT_DEV_WORKER=off)')
  } else if (!process.env.NEON_DATABASE_URL && !process.env.DATABASE_URL) {
    log('worker', 'not started: it needs NEON_DATABASE_URL')
  } else {
    startService('worker', 'worker/index.ts')
  }

  const deadline = Date.now() + API_START_TIMEOUT_MS
  while (Date.now() < deadline) {
    if (await apiAnswers()) return
    await delay(250)
  }
  log('api', `no answer at ${apiUrl.origin}/health yet; starting Electron anyway`)
}

async function apiAnswers() {
  try {
    const response = await fetch(new URL('/health', apiUrl), { signal: AbortSignal.timeout(1000) })
    return response.ok
  } catch {
    return false
  }
}

/**
 * Runs a server entry point and restarts it when its source changes, or after a crash once
 * a fix lands. Each line it prints is prefixed with its name.
 *
 * Not `node --watch`: on Windows that restarts on any change notification for a file the
 * process loaded, including the last-access time NTFS writes when something reads
 * node_modules (an antivirus scan, the search indexer). The worker restarted every few
 * minutes mid-heal, its lease expired, and the heal was reclaimed or failed. A restart here
 * needs a file whose modification time is newer than the service's last start.
 *
 * @param {'api' | 'worker'} name
 * @param {string} entry relative to server/
 * @param {Record<string, string>} [env]
 */
function startService(name, entry, env = {}) {
  const slot = services.length
  let startedAt = 0
  let restarting = false
  let timer = null

  const launch = () => {
    startedAt = Date.now()
    const child = spawn(process.execPath, ['--experimental-strip-types', entry], {
      cwd: serverRoot,
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    createInterface({ input: child.stdout }).on('line', (line) => log(name, line))
    createInterface({ input: child.stderr }).on('line', (line) => log(name, line, process.stderr))
    child.on('exit', (code, signal) => {
      if (shuttingDown || restarting || services[slot] !== child) return
      log(name, `exited (${signal ?? code}); waiting for a change to restart`)
    })
    services[slot] = child
  }

  const restart = async () => {
    if (shuttingDown || restarting) return
    restarting = true
    log(name, `Restarting '${entry}'`)
    try {
      await stopService(services[slot])
    } finally {
      restarting = false
    }
    if (!shuttingDown) launch()
  }

  const onChange = (root) => (_event, file) => {
    if (!file || IGNORED_SOURCE.test(file)) return
    let modified
    try {
      modified = statSync(path.join(root, file)).mtimeMs
    } catch {
      // Removed or renamed away: the import graph changed.
      modified = Date.now()
    }
    if (modified <= startedAt) return
    clearTimeout(timer)
    timer = setTimeout(() => void restart(), 300)
  }

  for (const root of SOURCE_ROOTS) {
    sourceWatchers.push(watch(root, { recursive: true }, onChange(root)))
  }
  launch()
}

/**
 * @param {'api' | 'worker'} name
 * @param {string} line
 */
function log(name, line, stream = process.stdout) {
  const tag = styleText(name === 'api' ? 'cyan' : 'magenta', `[${name}]`.padEnd(8), { stream })
  stream.write(`${tag} ${line}\n`)
}

/**
 * Stops a server process, killing it outright if it has not exited in 5 s (an
 * API still draining a stream, say).
 *
 * @param {import('node:child_process').ChildProcess} child
 */
async function stopService(child) {
  if (child.exitCode !== null || child.signalCode !== null) return
  const exited = once(child, 'exit')
  child.kill()
  const timer = setTimeout(() => child.kill('SIGKILL'), 5000)
  await exited
  clearTimeout(timer)
}

/**
 * Bundles a Node-side package in watch mode. Resolves once the first build has
 * landed on disk, so Electron never boots against a missing entry point.
 *
 * @param {'main' | 'preload'} pkg
 * @param {() => void} onRebuild
 */
async function watchPackage(pkg, onRebuild) {
  const watcher = await build({
    configFile: configFor(pkg),
    build: { watch: {} },
    logLevel: 'warn',
  })

  let isFirstBuild = true

  await new Promise((resolve, reject) => {
    watcher.on('event', (event) => {
      if (event.code === 'ERROR') {
        console.error(`[${pkg}] build failed\n`, event.error)
        if (isFirstBuild) reject(event.error)
        return
      }
      if (event.code !== 'END') return

      if (isFirstBuild) {
        isFirstBuild = false
        resolve()
      } else {
        console.log(`[${pkg}] rebuilt — restarting Electron`)
        onRebuild()
      }
    })
  })

  return watcher
}

/** Collapses a burst of rebuilds (main + preload) into a single relaunch. */
function scheduleRestart() {
  if (shuttingDown) return
  clearTimeout(restartTimer)
  restartTimer = setTimeout(() => void restartElectron(), 120)
}

function startElectron() {
  // Extra CLI args pass straight through, e.g. `pnpm dev --remote-debugging-port=9222`.
  electronProcess = spawn(electronPath, ['.', ...process.argv.slice(2)], {
    cwd: root,
    stdio: 'inherit',
    env: {
      ...process.env,
      ADAMANT_API_URL: apiUrl.origin,
      NODE_ENV: 'development',
      VITE_DEV_SERVER_URL: devServerUrl,
    },
  })

  const child = electronProcess
  child.on('exit', (code) => {
    // Quitting the app ends the dev session; a restart-kill does not.
    if (child === electronProcess && !shuttingDown) void shutdown(code ?? 0)
  })
}

async function restartElectron() {
  if (restarting) {
    restartQueued = true
    return
  }
  restarting = true
  try {
    do {
      restartQueued = false
      const previous = electronProcess
      electronProcess = null

      if (previous && previous.exitCode === null) {
        previous.kill()
        await once(previous, 'exit')
      }

      if (shuttingDown) return
      startElectron()
    } while (restartQueued)
  } finally {
    restarting = false
  }
}

/** @param {number} code */
async function shutdown(code) {
  if (shuttingDown) return
  shuttingDown = true
  clearTimeout(restartTimer)

  const previous = electronProcess
  electronProcess = null
  if (previous && previous.exitCode === null) previous.kill()

  await Promise.allSettled([
    ...watchers.map((w) => w.close()),
    ...sourceWatchers.map((w) => w.close()),
    server.close(),
    ...services.map(stopService),
  ])
  process.exit(code)
}
