import { readFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app, session } from 'electron'
import { type HardwareAcceleration } from '@adamant/desktop-contract'
import {
  DISK_CACHE_BYTES,
  HEAP_LIMIT_MB,
  memoryWarnings,
  parseGpuPreference,
  UNUSED_CHROMIUM_FEATURES,
} from './power-rules.mjs'

// How the app spends the machine's CPU, memory, disk and battery on macOS and Windows. Chromium
// reads its switches once, at start, so the first two run before `app.whenReady()`; the rest
// need the app ready.
//
// Background throttling stays Chromium's, all of it. A covered (macOS), minimised or hidden
// window stops drawing, its animations stop, and its timers slow down the longer it is hidden.
// Nothing the window needs lives on a timer there: the activity stream and every API call run
// in main, and the renderer's polls run only while it is visible (lib/dom/visible-interval.ts,
// `refetchIntervalInBackground: false`). So no throttle is switched off to protect one.

/** Before ready: unused Chromium features off, the disk cache capped, the heap ceiling raised. */
export function configureChromium(): void {
  // One switch: a second `disable-features` would replace the first.
  app.commandLine.appendSwitch('disable-features', UNUSED_CHROMIUM_FEATURES.join(','))
  app.commandLine.appendSwitch('disk-cache-size', String(DISK_CACHE_BYTES))
  // Long-lived terminals, diffs and heal transcripts stay in the renderer; the default ceiling
  // is close enough for a big session to run out. The sampler below says when one gets near.
  app.commandLine.appendSwitch('js-flags', `--max-old-space-size=${String(HEAP_LIMIT_MB)}`)
}

const GPU_FILE = 'gpu-acceleration.json'
const gpuFile = (): string => join(app.getPath('userData'), GPU_FILE)

/**
 * Before ready, and read synchronously because nothing else is running yet:
 * `app.disableHardwareAcceleration()` is refused once the app is ready. Off is for a GPU driver
 * that draws the window wrong or crashes it; the CPU then draws everything, at a cost.
 */
export function applyGpuPreference(): void {
  let raw: string | null = null
  try {
    raw = readFileSync(gpuFile(), 'utf8')
  } catch {
    // First run: the GPU stays on.
  }
  if (!parseGpuPreference(raw)) {
    app.disableHardwareAcceleration()
    console.info('[performance] hardware acceleration off, as saved')
  }
}

/** The saved choice, and what this launch started with. */
export function getHardwareAcceleration(): HardwareAcceleration {
  let saved = true
  try {
    saved = parseGpuPreference(readFileSync(gpuFile(), 'utf8'))
  } catch {
    // Never saved: on.
  }
  return { saved, active: app.isHardwareAccelerationEnabled() }
}

/** Saved for the next launch: Chromium cannot switch its GPU process on or off while running. */
export async function setHardwareAcceleration(enabled: boolean): Promise<HardwareAcceleration> {
  await writeFile(gpuFile(), JSON.stringify({ hardwareAcceleration: enabled }))
  console.info(`[performance] hardware acceleration ${enabled ? 'on' : 'off'} from next launch`)
  return { saved: enabled, active: app.isHardwareAccelerationEnabled() }
}

/**
 * After ready: V8 keeps the bytecode it compiled for the app's scripts on disk, so a later
 * launch skips parsing and compiling them again.
 */
export function configureCodeCache(): void {
  session.defaultSession.setCodeCachePath(join(app.getPath('userData'), 'v8-code-cache'))
}

/**
 * Windows only: the AppUserModelID groups the app's notifications under its own name and icon.
 * Without it a heal's notification is attributed to Electron. It must match `appId` in
 * electron-builder.yml, which the installer registers.
 */
export function configureAppUserModelId(): void {
  if (process.platform === 'win32') app.setAppUserModelId('dev.adamant.app')
}

const MEMORY_SAMPLE_INTERVAL_MS = 5 * 60_000

/**
 * Every five minutes, logs a renderer whose memory nears the heap ceiling (at most once an hour
 * each), so a leak or an outsized session shows up in Settings ▸ Diagnostics before it ends in
 * a crash. Unreferenced, so it never keeps the app alive.
 */
export function startRendererMemorySampler(): void {
  let lastWarnedAt = new Map<number, number>()
  const timer = setInterval(() => {
    const renderers = app
      .getAppMetrics()
      .filter((metric) => metric.type === 'Tab')
      .map((metric) => ({
        pid: metric.pid,
        workingSetKb: metric.memory.workingSetSize,
        peakWorkingSetKb: metric.memory.peakWorkingSetSize,
      }))
    const { warn, next } = memoryWarnings(renderers, lastWarnedAt, Date.now())
    lastWarnedAt = next
    for (const renderer of warn) {
      console.warn(
        `[performance] renderer ${String(renderer.pid)} is using ${String(Math.round(renderer.workingSetKb / 1024))} MB (peak ${String(Math.round(renderer.peakWorkingSetKb / 1024))} MB), near its ${String(HEAP_LIMIT_MB)} MB heap limit`,
      )
    }
  }, MEMORY_SAMPLE_INTERVAL_MS)
  timer.unref()
}
