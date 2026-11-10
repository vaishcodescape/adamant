// Stub for traycer clients/gui-app/src/lib/logger.ts (MIT): the same appLogger surface, written
// to the console. Traycer's structured log relay to the desktop host is not ported.

export type AppLogLevel = 'debug' | 'info' | 'warn' | 'error'

export type AppLogValue =
  | string
  | number
  | boolean
  | null
  | readonly AppLogValue[]
  | { readonly [key: string]: AppLogValue }

export type AppLogFields = Readonly<Record<string, AppLogValue>>

const PREFIX = '[adamant]'

function describeError(error: unknown): AppLogFields {
  if (error instanceof Error) {
    return { name: error.name, message: error.message, stack: error.stack ?? null }
  }
  return { name: typeof error, message: String(error), stack: null }
}

export const appLogger = {
  debug(message: string, fields: AppLogFields): void {
    if (import.meta.env.DEV) console.debug(PREFIX, message, fields)
  },
  info(message: string, fields: AppLogFields): void {
    console.info(PREFIX, message, fields)
  },
  warn(message: string, fields: AppLogFields): void {
    console.warn(PREFIX, message, fields)
  },
  error(message: string, fields: AppLogFields, error: unknown): void {
    console.error(PREFIX, message, { ...fields, error: describeError(error) })
  },
  errorSummary(message: string, fields: AppLogFields, error: unknown): void {
    const summary =
      error instanceof Error ? { name: error.name, messageLength: error.message.length } : {}
    console.error(PREFIX, message, { ...fields, error: summary })
  },
}

export function describeLogError(error: unknown): AppLogFields {
  return describeError(error)
}
