import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { app } from 'electron'
import { type LogTail } from '@adamant/desktop-contract'

const MAX_BYTES = 1024 * 1024
const TAIL_LINES = 400

function logPath(): string {
  return join(app.getPath('logs'), 'main.log')
}

function write(level: 'info' | 'warn' | 'error', parts: unknown[]): void {
  const text = parts
    .map((part) => (part instanceof Error ? (part.stack ?? part.message) : String(part)))
    .join(' ')
  const path = logPath()
  try {
    mkdirSync(dirname(path), { recursive: true })
    // One rotation is enough for a diagnostics tail; it keeps the file from growing forever.
    if ((statSync(path, { throwIfNoEntry: false })?.size ?? 0) > MAX_BYTES) {
      renameSync(path, `${path}.1`)
    }
    appendFileSync(path, `${new Date().toISOString()} ${level.toUpperCase()} ${text}\n`)
  } catch {
    // Logging must never take the app down.
  }
}

/**
 * Mirrors main's console to a file in the OS log directory, so Settings ▸ Diagnostics has
 * something to show. Session tokens never reach the console (api-client keeps them), so they
 * never reach this file either.
 */
export function installLogFile(): void {
  for (const level of ['info', 'warn', 'error'] as const) {
    const original = console[level].bind(console)
    console[level] = (...parts: unknown[]) => {
      original(...parts)
      write(level, parts)
    }
  }
  write('info', [`Adamant ${app.getVersion()} started`])
}

export function readLogTail(): LogTail {
  const path = logPath()
  let text = ''
  try {
    text = readFileSync(path, 'utf8')
  } catch {
    // A missing log is an empty tail. `text` stays empty.
  }
  const lines = text.split('\n').filter((line) => line.length > 0)
  return { path, lines: lines.slice(-TAIL_LINES) }
}

export function logFilePath(): string {
  return logPath()
}
