/**
 * Safe fixture server — the REPAIRED implementation.
 *
 * Uses the two-phase containment algorithm:
 *   Phase 1: path.resolve + path.relative (lexical containment).
 *   Phase 2: fs.realpathSync + path.relative (canonical, catches symlinks).
 *
 * Formal containment property:
 *   Given root R and user input U:
 *     const resolved = path.resolve(R, U)
 *     const relative = path.relative(R, resolved)
 *     lexicallyInside = (
 *       relative === '' ||
 *       (relative !== '..' &&
 *        !relative.startsWith(`..${path.sep}`) &&
 *        !path.isAbsolute(relative))
 *     )
 *   Then verify canonically with fs.realpathSync to catch symlink escapes.
 *
 * This satisfies the oracle's pass criterion for all unconditional traversal cases.
 */

import express from 'express'
import * as path from 'node:path'
import * as fs from 'node:fs'

const FILES_ROOT = path.resolve(process.cwd(), 'files')
const PORT = Number(process.env['PORT'] ?? 4578)

/**
 * Returns true when userInput resolves to a path inside root.
 *
 * Phase 1: lexical check using path.resolve + path.relative.
 *   - path.resolve is used (not path.join) so that absolute user inputs
 *     such as '/etc/passwd' are detected as absolute paths by path.relative.
 *   - path.join('/srv/files', '/etc/passwd') → '/srv/files/etc/passwd' (accidentally safe)
 *   - path.resolve('/srv/files', '/etc/passwd') → '/etc/passwd' (correctly detected)
 *
 * Phase 2: canonical check using fs.realpathSync.
 *   - Catches symlink escapes: a symlink inside the root pointing outside.
 *   - If realpath throws (file not found), falls back to the lexical result.
 */
function isSafe(root: string, userInput: string): boolean {
  if (userInput.includes('\0')) return false
  const lexical = path.resolve(root, userInput)
  if (!lexicallyInside(root, lexical)) return false
  try {
    const realRoot = fs.realpathSync(root)
    const realTarget = fs.realpathSync(lexical)
    return lexicallyInside(realRoot, realTarget)
  } catch {
    // Target does not exist: lexical check is sufficient.
    return true
  }
}

function lexicallyInside(resolvedRoot: string, resolvedTarget: string): boolean {
  const relative = path.relative(resolvedRoot, resolvedTarget)
  if (path.isAbsolute(relative)) return false
  if (relative === '..') return false
  if (relative.startsWith(`..${path.sep}`)) return false
  return true
}

const app = express()

app.get('/file', (req, res) => {
  const name = req.query['name']
  if (typeof name !== 'string' || name.length === 0) {
    res.status(400).send('missing name')
    return
  }

  // Phase 1 + 2: containment guard.
  if (!isSafe(FILES_ROOT, name)) {
    res.status(403).send('forbidden')
    return
  }

  const filePath = path.resolve(FILES_ROOT, name)

  try {
    const content = fs.readFileSync(filePath)
    res.status(200).send(content)
  } catch {
    res.status(404).send('not found')
  }
})

app.listen(PORT, () => {
  process.stdout.write(`safe fixture listening on ${PORT}\n`)
})
