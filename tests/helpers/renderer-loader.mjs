// Resolves the renderer's `@/` alias and extensionless relative imports so node:test can load
// apps/desktop/src/renderer sources unchanged. Test-only; nothing here ships.
import { existsSync, statSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import path from 'node:path'

const SRC = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../apps/desktop/src/renderer',
)
const EXTS = ['.ts', '.tsx', '/index.ts', '/index.tsx']

function probe(base) {
  if (existsSync(base) && statSync(base).isFile()) return base
  for (const ext of EXTS) if (existsSync(base + ext)) return base + ext
  return null
}

export async function resolve(specifier, context, next) {
  let base = null
  if (specifier.startsWith('@/')) base = path.join(SRC, specifier.slice(2))
  else if (specifier.startsWith('.') && context.parentURL?.startsWith('file:')) {
    base = path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier)
  }
  if (base !== null) {
    const hit = probe(base)
    if (hit !== null) return next(pathToFileURL(hit).href, context)
  }
  return next(specifier, context)
}
