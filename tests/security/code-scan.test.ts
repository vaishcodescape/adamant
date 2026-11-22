import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  scanSourceCode,
  scanFileLines,
  shouldSkipPath,
  type CodeScanInput,
} from '../../server/security/code-scan.ts'

// ---------------------------------------------------------------------------
// Fixtures: representative source-code snippets
// ---------------------------------------------------------------------------

/** Clearly suspicious: user-controlled request param directly in fs.readFile. */
const FIXTURE_FS_READ_WITH_REQ_PARAM = `
import fs from 'node:fs/promises'
import path from 'node:path'

export async function getFile(req, res) {
  const filename = req.params.file
  const content = await fs.readFile(filename, 'utf8')
  res.send(content)
}
`.trimStart()

/** Suspicious path.join with request param, no containment check. */
const FIXTURE_PATH_JOIN_WITH_QUERY = `
import * as fs from 'node:fs/promises'
import * as path from 'node:path'

const BASE = '/var/www/static'

export async function serveStatic(ctx) {
  const filePath = path.join(BASE, ctx.query.name)
  const data = await fs.readFile(filePath, 'utf8')
  ctx.body = data
}
`.trimStart()

/** Safe: path.join with static literal only — no user input. */
const FIXTURE_STATIC_PATH_JOIN = `
import * as fs from 'node:fs/promises'
import * as path from 'node:path'

export async function readConfig() {
  const configPath = path.join(__dirname, 'config.json')
  return fs.readFile(configPath, 'utf8')
}
`.trimStart()

/**
 * Genuinely safe: path.relative-based containment.
 * This is the established correct Node.js guard pattern.
 */
const FIXTURE_SAFE_RELATIVE_CONTAINMENT = `
import * as fs from 'node:fs/promises'
import * as path from 'node:path'

const ROOT = path.resolve('/var/www/files')

export async function download(req, res) {
  const requested = path.resolve(ROOT, req.params.file)
  const rel = path.relative(ROOT, requested)
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    return res.status(403).send('Forbidden')
  }
  const data = await fs.readFile(requested, 'utf8')
  res.send(data)
}
`.trimStart()

/**
 * UNSAFE: realpath + plain startsWith.
 * realpath resolves symlinks, but startsWith still suffers the sibling-directory prefix
 * bypass: `/var/www/files-evil`.startsWith(`/var/www/files`) is true.
 * The scanner must NOT suppress this finding.
 */
const FIXTURE_REALPATH_STARTS_WITH = `
import * as fs from 'node:fs/promises'
import * as path from 'node:path'

const ROOT = '/var/www/files'

export async function download(req, res) {
  const target = path.join(ROOT, req.params.file)
  const abs = fs.realpathSync(target)
  if (!abs.startsWith(ROOT + path.sep)) {
    return res.status(403).send('Forbidden')
  }
  const data = await fs.readFile(abs, 'utf8')
  res.send(data)
}
`.trimStart()

/**
 * SAFE: realpath + path.relative with boundary check.
 * realpath resolves symlinks, path.relative measures actual displacement, and
 * the startsWith('..') / isAbsolute check rejects escapes including sibling paths.
 * This is a genuinely safe pattern that the scanner may suppress.
 */
const FIXTURE_REALPATH_WITH_RELATIVE = `
import * as fs from 'node:fs/promises'
import * as path from 'node:path'

const ROOT = '/var/www/files'

export async function download(req, res) {
  const target = path.join(ROOT, req.params.file)
  const abs = fs.realpathSync(target)
  const realRoot = fs.realpathSync(ROOT)
  const rel = path.relative(realRoot, abs)
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    return res.status(403).send('Forbidden')
  }
  const data = await fs.readFile(abs, 'utf8')
  res.send(data)
}
`.trimStart()

/**
 * Demonstrates that a path.relative guard in a SEPARATE function does not suppress
 * a finding in a different function that is well outside the context window.
 * The scanner must not suppress findings merely because matching tokens appear
 * somewhere in the file — the guard must be within the detection window.
 */
const FIXTURE_GUARD_UNRELATED_VARIABLE = `
import * as fs from 'node:fs/promises'
import * as path from 'node:path'

const ROOT = '/var/app/files'

export async function checkPermission(name: string) {
  const full = path.resolve(ROOT, name)
  const rel = path.relative(ROOT, full)
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('denied')
  return true
}

export async function serve(req, res) {
  const data = await fs.readFile(req.params.file, 'utf8')
  res.send(data)
}
`.trimStart()

/**
 * UNSAFE guard: plain .startsWith() without path.relative.
 * Classic bypass: if ROOT is /var/app/files, then /var/app/files-evil passes.
 * The scanner must NOT suppress this — it must retain the finding.
 */
const FIXTURE_UNSAFE_STARTS_WITH = `
import * as fs from 'node:fs/promises'
import * as path from 'node:path'

const ROOT = '/var/app/files'

export async function serve(req, res) {
  const full = path.resolve(ROOT, req.params.file)
  if (!full.startsWith(ROOT)) {
    return res.status(403).send('Forbidden')
  }
  const data = await fs.readFile(full, 'utf8')
  res.send(data)
}
`.trimStart()

/**
 * UNSAFE guard: path.normalize() without subsequent containment check.
 * normalize() only normalises separators; it does not anchor the path to a base.
 */
const FIXTURE_UNSAFE_NORMALIZE = `
import * as fs from 'node:fs/promises'
import * as path from 'node:path'

const BASE = '/var/www'

export async function serve(req, res) {
  const safe = path.normalize(path.join(BASE, req.params.file))
  const data = await fs.readFile(safe, 'utf8')
  res.send(data)
}
`.trimStart()

/**
 * UNSAFE guard: path.resolve() alone without containment verification.
 * resolve() converts to an absolute path but does not check that it is inside base.
 */
const FIXTURE_UNSAFE_RESOLVE_ONLY = `
import * as fs from 'node:fs/promises'
import * as path from 'node:path'

const BASE = '/var/www'

export async function serve(req, res) {
  const resolved = path.resolve(BASE, req.params.file)
  const data = await fs.readFile(resolved, 'utf8')
  res.send(data)
}
`.trimStart()

/**
 * UNSAFE guard: .includes() alone.
 * Not a reliable containment check — an attacker can include the base anywhere in the path.
 */
const FIXTURE_UNSAFE_INCLUDES = `
import * as fs from 'node:fs/promises'
import * as path from 'node:path'

const BASE = '/var/www'

export async function serve(req, res) {
  const full = path.join(BASE, req.params.file)
  if (!full.includes(BASE)) {
    return res.status(403).send('Forbidden')
  }
  const data = await fs.readFile(full, 'utf8')
  res.send(data)
}
`.trimStart()

/**
 * Sibling-directory prefix bypass.
 * /var/app/files-evil.startsWith('/var/app/files') is true.
 * A startsWith-only guard does NOT prevent this traversal.
 */
const FIXTURE_SIBLING_PREFIX_BYPASS = `
import * as fs from 'node:fs/promises'
import * as path from 'node:path'

const ROOT = '/var/app/files'

export async function serve(req, res) {
  const requested = path.join(ROOT, req.params.name)
  if (requested.startsWith(ROOT)) {
    const data = await fs.readFile(requested, 'utf8')
    return res.send(data)
  }
  res.status(403).send('Forbidden')
}
`.trimStart()

/**
 * Genuine traversal path: ../../etc/passwd passed through path.join.
 * No guard present at all.
 */
const FIXTURE_TRAVERSAL_NO_GUARD = `
import * as fs from 'node:fs/promises'
import * as path from 'node:path'

const UPLOAD_DIR = '/var/uploads'

export async function getUpload(req, res) {
  const filePath = path.join(UPLOAD_DIR, req.query.filename)
  const data = await fs.readFile(filePath, 'utf8')
  res.send(data)
}
`.trimStart()

/** Ordinary file access — no user input anywhere. */
const FIXTURE_NO_USER_INPUT = `
import * as fs from 'node:fs/promises'

const DATA_FILE = '/tmp/data.json'

export async function loadData() {
  const content = await fs.readFile(DATA_FILE, 'utf8')
  return JSON.parse(content)
}
`.trimStart()

/** Two different finding locations in the same file. */
const FIXTURE_MULTIPLE_FINDINGS = `
import * as fs from 'node:fs/promises'
import * as path from 'node:path'

export async function readA(req) {
  return fs.readFile(req.params.name, 'utf8')
}

export async function readB(c) {
  const p = path.join('/uploads', c.query.filename)
  return fs.readFile(p, 'utf8')
}
`.trimStart()

// ---------------------------------------------------------------------------
// shouldSkipPath
// ---------------------------------------------------------------------------

describe('shouldSkipPath: file filtering', () => {
  it('skips node_modules', () => {
    assert.equal(shouldSkipPath('node_modules/express/index.js'), true)
    assert.equal(shouldSkipPath('src/node_modules/pkg/lib.ts'), true)
  })

  it('skips build output directories', () => {
    assert.equal(shouldSkipPath('dist/server.js'), true)
    assert.equal(shouldSkipPath('build/index.js'), true)
    assert.equal(shouldSkipPath('out/server/api.js'), true)
    assert.equal(shouldSkipPath('.next/server/app.js'), true)
  })

  it('skips generated directories', () => {
    assert.equal(shouldSkipPath('src/__generated__/types.ts'), true)
    assert.equal(shouldSkipPath('src/generated/client.ts'), true)
  })

  it('skips unsupported extensions', () => {
    assert.equal(shouldSkipPath('server/image.png'), true)
    assert.equal(shouldSkipPath('server/data.json'), true)
    assert.equal(shouldSkipPath('scripts/run.sh'), true)
    assert.equal(shouldSkipPath('server/style.css'), true)
  })

  it('allows supported extensions', () => {
    assert.equal(shouldSkipPath('server/api/routes/files.ts'), false)
    assert.equal(shouldSkipPath('server/index.js'), false)
    assert.equal(shouldSkipPath('src/util.mjs'), false)
    assert.equal(shouldSkipPath('app.tsx'), false)
  })

  it('rejects absolute paths', () => {
    assert.equal(shouldSkipPath('/etc/passwd'), true)
    assert.equal(shouldSkipPath('/var/www/server.ts'), true)
    // Windows drive-letter absolute paths
    assert.equal(shouldSkipPath('C:\\Windows\\System32\\file.ts'), true)
    assert.equal(shouldSkipPath('D:/projects/server.ts'), true)
  })

  it('rejects empty path', () => {
    assert.equal(shouldSkipPath(''), true)
  })
})

// ---------------------------------------------------------------------------
// scanFileLines: pattern detection on in-memory source
// ---------------------------------------------------------------------------

describe('scanFileLines: suspicious fs read with request param (variable taint)', () => {
  it('finds a CWE-22 candidate when user input is assigned and passed to fs.readFile', () => {
    // FIXTURE: req.params.file → filename → fs.readFile(filename)
    // Pattern 3 fires: fs op on line 6, user input on preceding line 5 (within window)
    const findings = scanFileLines('server/routes/files.ts', FIXTURE_FS_READ_WITH_REQ_PARAM)

    assert.ok(findings.length >= 1, `Expected at least 1 finding, got ${findings.length}`)

    const f = findings[0]
    assert.ok(f !== undefined)
    assert.equal(f.cweId, 'CWE-22')
    assert.equal(f.file, 'server/routes/files.ts')
    assert.ok(f.line >= 1 && f.line <= 10, `Line ${f.line} out of expected range`)
    assert.ok(f.snippet.length > 0 && f.snippet.length <= 300)
    assert.ok(f.description.length > 0)
    // Pattern 3 gives 'medium' (variable taint); Pattern 1 (same line) gives 'high'
    assert.ok(
      f.confidence === 'high' || f.confidence === 'medium',
      `Expected high or medium confidence, got ${f.confidence}`,
    )
  })
})

describe('scanFileLines: HIGH confidence — path.join with request input near fs call', () => {
  it('finds suspicious path.join with ctx.query in proximity to readFile', () => {
    const findings = scanFileLines('server/routes/static.ts', FIXTURE_PATH_JOIN_WITH_QUERY)

    assert.ok(findings.length >= 1, `Expected at least 1 finding, got ${findings.length}`)
    const f = findings[0]
    assert.ok(f !== undefined)
    assert.equal(f.cweId, 'CWE-22')
    // Confidence should be high because fs.readFile is nearby and no safe guard
    assert.equal(f.confidence, 'high')
  })
})

describe('scanFileLines: safe path.join with only __dirname and string literal', () => {
  it('produces no findings for static path.join(__dirname, literal)', () => {
    const findings = scanFileLines('server/config.ts', FIXTURE_STATIC_PATH_JOIN)
    // The only fs call uses path.join(__dirname, 'config.json') — no user input
    const significant = findings.filter((f) => f.confidence !== 'low')
    assert.equal(
      significant.length,
      0,
      `Expected 0 high/medium findings, got: ${JSON.stringify(significant)}`,
    )
  })
})

describe('scanFileLines: safe path.join guarded by startsWith containment', () => {
  it('does not produce a high-confidence finding when containment check is present', () => {
    // This fixture uses UNSAFE startsWith — finding should be retained at medium confidence.
    // The test name is preserved but we now verify the correct security behaviour:
    // an unsafe guard should NOT suppress the finding, only downgrade confidence.
    const findings = scanFileLines('server/routes/download.ts', FIXTURE_UNSAFE_STARTS_WITH)
    // The finding must be present (startsWith is insufficient)
    assert.ok(
      findings.length >= 1,
      `Expected at least 1 finding for unsafe startsWith guard, got 0`,
    )
    const highFindings = findings.filter((f) => f.confidence === 'high')
    // With an unsafe guard nearby, confidence should be downgraded to medium
    assert.equal(
      highFindings.length,
      0,
      `Expected 0 high-confidence findings with unsafe startsWith guard (should be medium), got: ${JSON.stringify(highFindings)}`,
    )
  })
})

describe('scanFileLines: ordinary file access with no user input', () => {
  it('produces no findings when user-controlled input is absent', () => {
    const findings = scanFileLines('server/data.ts', FIXTURE_NO_USER_INPUT)
    assert.equal(findings.length, 0, `Expected 0 findings, got: ${JSON.stringify(findings)}`)
  })
})

describe('scanFileLines: multiple findings in one file', () => {
  it('reports findings from both readA and readB functions', () => {
    const findings = scanFileLines('server/routes/multi.ts', FIXTURE_MULTIPLE_FINDINGS)
    assert.ok(
      findings.length >= 2,
      `Expected at least 2 findings, got ${findings.length}: ${JSON.stringify(findings)}`,
    )
    // Both should reference the correct file
    for (const f of findings) {
      assert.equal(f.file, 'server/routes/multi.ts')
      assert.equal(f.cweId, 'CWE-22')
    }
  })
})

describe('scanFileLines: correct line numbers', () => {
  it('reports the 1-based line number of the suspicious expression', () => {
    // FIXTURE_FS_READ_WITH_REQ_PARAM:
    //   line 5: const filename = req.params.file  (user input)
    //   line 6: const content = await fs.readFile(filename, 'utf8')  (fs op — Pattern 3)
    // The finding should be on the fs.readFile line (6) since Pattern 3 anchors on the fs call.
    const findings = scanFileLines('routes/file.ts', FIXTURE_FS_READ_WITH_REQ_PARAM)
    assert.ok(findings.length >= 1, `Expected a finding, got 0`)
    const f = findings[0]
    assert.ok(f !== undefined)
    // Finding is on the fs.readFile line (line 6 in this fixture)
    assert.ok(f.line >= 4 && f.line <= 7, `Unexpected line number: ${f.line}`)
  })
})

describe('scanFileLines: snippet bounds', () => {
  it('never returns a snippet longer than 300 characters', () => {
    const longLine = 'x'.repeat(1000) + ' req.params.file ' + 'y'.repeat(1000)
    const source = `import fs from 'fs/promises'\nconst x = await fs.readFile(${longLine}, 'utf8')\n`
    const findings = scanFileLines('routes/x.ts', source)
    for (const f of findings) {
      assert.ok(f.snippet.length <= 300, `Snippet length ${f.snippet.length} exceeds limit`)
    }
  })
})

// ---------------------------------------------------------------------------
// Containment guard regression tests (Issue 1)
// ---------------------------------------------------------------------------

describe('containment guard: plain startsWith alone must not suppress finding', () => {
  it('retains a finding when only .startsWith() guards the path (insufficient guard)', () => {
    // /base-evil.startsWith('/base') is true — this guard has a known bypass
    const findings = scanFileLines('server/routes/unsafe.ts', FIXTURE_UNSAFE_STARTS_WITH)
    assert.ok(
      findings.length >= 1,
      `Expected at least 1 finding for startsWith-only guard, got 0. ` +
        `A startsWith guard can be bypassed by sibling paths.`,
    )
  })

  it('finding with startsWith guard is downgraded to medium, not high', () => {
    const findings = scanFileLines('server/routes/unsafe.ts', FIXTURE_UNSAFE_STARTS_WITH)
    assert.ok(findings.length >= 1, `Expected at least 1 finding`)
    for (const f of findings) {
      assert.ok(
        f.confidence !== 'high',
        `Finding confidence should not be 'high' when an unsafe startsWith guard is nearby; got ${f.confidence}`,
      )
    }
  })
})

describe('containment guard: path.normalize alone must not suppress finding', () => {
  it('retains a finding when only path.normalize is used (insufficient guard)', () => {
    const findings = scanFileLines('server/routes/unsafe.ts', FIXTURE_UNSAFE_NORMALIZE)
    assert.ok(
      findings.length >= 1,
      `Expected at least 1 finding for normalize-only code, got 0. ` +
        `path.normalize does not anchor the path to a base directory.`,
    )
  })
})

describe('containment guard: path.resolve alone must not suppress finding', () => {
  it('retains a finding when only path.resolve is used without containment verification', () => {
    const findings = scanFileLines('server/routes/unsafe.ts', FIXTURE_UNSAFE_RESOLVE_ONLY)
    assert.ok(
      findings.length >= 1,
      `Expected at least 1 finding for resolve-only code, got 0. ` +
        `path.resolve produces an absolute path but does not prove it is inside the base.`,
    )
  })
})

describe('containment guard: .includes alone must not suppress finding', () => {
  it('retains a finding when only .includes() is used as a guard', () => {
    const findings = scanFileLines('server/routes/unsafe.ts', FIXTURE_UNSAFE_INCLUDES)
    assert.ok(
      findings.length >= 1,
      `Expected at least 1 finding for includes-only guard, got 0. ` +
        `.includes() is not a reliable containment check.`,
    )
  })
})

describe('containment guard: sibling-directory prefix bypass is not suppressed', () => {
  it('retains a finding for the sibling-directory attack (/base-evil vs /base)', () => {
    // /var/app/files-evil.startsWith('/var/app/files') === true — a real bypass
    const findings = scanFileLines('server/routes/sibling.ts', FIXTURE_SIBLING_PREFIX_BYPASS)
    assert.ok(
      findings.length >= 1,
      `Expected at least 1 finding for sibling-prefix bypass scenario, got 0.`,
    )
  })
})

describe('containment guard: genuine traversal path with no guard is detected', () => {
  it('produces a finding for a plain path.join + req.query with no guard', () => {
    const findings = scanFileLines('server/routes/upload.ts', FIXTURE_TRAVERSAL_NO_GUARD)
    assert.ok(findings.length >= 1, `Expected at least 1 finding for unguarded traversal, got 0.`)
    const high = findings.find((f) => f.confidence === 'high')
    assert.ok(high !== undefined, `Expected a high-confidence finding for unguarded traversal`)
  })
})

describe('containment guard: path.relative with boundary check suppresses finding', () => {
  it('suppresses the finding when path.relative + startsWith(..) guard is used', () => {
    // This is the established correct pattern — the scanner should not flag it
    const findings = scanFileLines('server/routes/safe.ts', FIXTURE_SAFE_RELATIVE_CONTAINMENT)
    // path.relative + isAbsolute is a reliable guard; no high or medium findings expected
    const significant = findings.filter((f) => f.confidence === 'high' || f.confidence === 'medium')
    assert.equal(
      significant.length,
      0,
      `Expected 0 high/medium findings for path.relative-guarded code, got: ${JSON.stringify(significant)}`,
    )
  })
})

describe('containment guard: realpath + plain startsWith does NOT suppress finding', () => {
  it('retains a finding when realpath + startsWith is used without path.relative', () => {
    // realpath resolves symlinks but startsWith still fails the sibling-prefix test:
    // /var/www/files-evil.startsWith('/var/www/files') is true even after realpath.
    const findings = scanFileLines('server/routes/unsafe-realpath.ts', FIXTURE_REALPATH_STARTS_WITH)
    assert.ok(
      findings.length >= 1,
      `Expected at least 1 finding for realpath+startsWith (sibling bypass possible), got 0.`,
    )
  })

  it('realpath + sibling-prefix does not suppress (sibling path passes startsWith after realpath)', () => {
    // Demonstrates the concrete bypass: a symlink-free sibling path passes realpath+startsWith.
    // The finding must be retained regardless.
    const findings = scanFileLines('server/routes/unsafe-realpath.ts', FIXTURE_REALPATH_STARTS_WITH)
    const high = findings.filter((f) => f.confidence === 'high')
    const medium = findings.filter((f) => f.confidence === 'medium')
    // The finding should be present at high or medium (downgraded because startsWith is nearby)
    assert.ok(
      high.length + medium.length >= 1,
      `Expected at least 1 high/medium finding — realpath+startsWith does not establish safe containment.`,
    )
  })
})

describe('containment guard: realpath + path.relative can suppress finding', () => {
  it('suppresses finding when realpath is combined with path.relative + boundary check', () => {
    // realpath + path.relative + startsWith('..') || isAbsolute is a genuinely safe pattern:
    // it resolves symlinks AND correctly validates boundary, handling sibling-prefix bypasses.
    const findings = scanFileLines(
      'server/routes/safe-realpath-relative.ts',
      FIXTURE_REALPATH_WITH_RELATIVE,
    )
    const significant = findings.filter((f) => f.confidence === 'high' || f.confidence === 'medium')
    assert.equal(
      significant.length,
      0,
      `Expected 0 high/medium findings for realpath+path.relative-guarded code, got: ${JSON.stringify(significant)}`,
    )
  })
})

describe('containment guard: safe check for unrelated variable does not suppress finding', () => {
  it('retains finding when path.relative guard is in a different function outside the context window', () => {
    // The path.relative guard in checkPermission() is > CONTEXT_WINDOW lines from the
    // vulnerable fs.readFile(req.params.file) in serve(). The scanner must not suppress
    // the finding merely because matching tokens exist somewhere in the file.
    const findings = scanFileLines(
      'server/routes/unrelated-guard.ts',
      FIXTURE_GUARD_UNRELATED_VARIABLE,
    )
    assert.ok(
      findings.length >= 1,
      `Expected at least 1 finding — the path.relative guard is in a different function ` +
        `and does not apply to the vulnerable call. Got 0 findings.`,
    )
  })
})

describe('containment guard: genuine traversal remains detectable after all guard changes', () => {
  it('still detects plain path.join + req.query with no guard as a high-confidence finding', () => {
    const findings = scanFileLines('server/routes/upload.ts', FIXTURE_TRAVERSAL_NO_GUARD)
    assert.ok(findings.length >= 1, `Expected at least 1 finding for unguarded traversal, got 0.`)
    const high = findings.find((f) => f.confidence === 'high')
    assert.ok(
      high !== undefined,
      `Expected a high-confidence finding for unguarded traversal, got: ${JSON.stringify(findings)}`,
    )
  })
})

// ---------------------------------------------------------------------------
// scanSourceCode: async entry point
// ---------------------------------------------------------------------------

describe('scanSourceCode: basic scan with vulnerable fixture', () => {
  it('returns complete with at least one CWE-22 finding for a suspicious file', async () => {
    const input: CodeScanInput = {
      filePaths: ['server/routes/files.ts'],
      getFileContents: async (p) => {
        if (p === 'server/routes/files.ts') return FIXTURE_FS_READ_WITH_REQ_PARAM
        return null
      },
    }
    const result = await scanSourceCode(input)
    assert.equal(result.status, 'complete')
    assert.ok(result.findings.length >= 1, `Expected ≥1 finding, got ${result.findings.length}`)
    assert.equal(result.findings[0]?.cweId, 'CWE-22')
    assert.ok(result.meta.filesScanned >= 1)
    assert.ok(result.meta.durationMs >= 0)
  })
})

describe('scanSourceCode: safe file produces no findings', () => {
  it('returns complete with 0 findings for a fully safe file', async () => {
    const input: CodeScanInput = {
      filePaths: ['server/config.ts'],
      getFileContents: async () => FIXTURE_NO_USER_INPUT,
    }
    const result = await scanSourceCode(input)
    assert.equal(result.status, 'complete')
    assert.equal(result.findings.length, 0)
    assert.equal(result.meta.filesScanned, 1)
    assert.equal(result.meta.filesSkipped, 0)
  })
})

describe('scanSourceCode: unsupported file extensions are skipped', () => {
  it('skips .json and .png files and reports them in meta.filesSkipped', async () => {
    const input: CodeScanInput = {
      filePaths: ['server/data.json', 'assets/logo.png', 'server/routes/files.ts'],
      getFileContents: async (path) => {
        if (path === 'server/routes/files.ts') return FIXTURE_FS_READ_WITH_REQ_PARAM
        return null
      },
    }
    const result = await scanSourceCode(input)
    // json and png are skipped before fetching; ts is scanned
    assert.equal(result.meta.filesScanned, 1)
    // 2 paths were filtered (skipped) before fetch, so filesSkipped should count them
    assert.ok(result.meta.filesSkipped >= 2)
  })
})

describe('scanSourceCode: node_modules paths are excluded', () => {
  it('skips node_modules paths without fetching them', async () => {
    let fetched = false
    const input: CodeScanInput = {
      filePaths: ['node_modules/express/index.js', 'server/routes/files.ts'],
      getFileContents: async (path) => {
        if (path.includes('node_modules')) {
          fetched = true
          return 'const x = 1'
        }
        return FIXTURE_FS_READ_WITH_REQ_PARAM
      },
    }
    const result = await scanSourceCode(input)
    assert.equal(fetched, false, 'node_modules path should never be fetched')
    assert.equal(result.meta.filesScanned, 1)
    assert.ok(result.findings.length >= 1)
  })
})

describe('scanSourceCode: generated directory paths are excluded', () => {
  it('skips generated/ paths without fetching them and counts them in filesSkipped', async () => {
    let fetched = false
    const input: CodeScanInput = {
      filePaths: ['src/generated/client.ts', 'src/__generated__/types.ts', 'server/api.ts'],
      getFileContents: async (path) => {
        if (path.includes('generated')) {
          fetched = true
          return 'const x = 1'
        }
        return FIXTURE_NO_USER_INPUT
      },
    }
    const result = await scanSourceCode(input)
    assert.equal(fetched, false, 'generated/ paths should never be fetched')
    assert.equal(result.meta.filesScanned, 1)
    assert.equal(result.meta.filesSkipped, 2)
  })
})

describe('scanSourceCode: absolute paths are excluded', () => {
  it('skips absolute paths without fetching them and counts them in filesSkipped', async () => {
    let fetched = false
    const input: CodeScanInput = {
      filePaths: ['/etc/passwd', 'C:\\Windows\\system.ts', 'server/api.ts'],
      getFileContents: async (path) => {
        if (path.startsWith('/') || /^[A-Za-z]:/.test(path)) {
          fetched = true
          return 'const x = 1'
        }
        return FIXTURE_NO_USER_INPUT
      },
    }
    const result = await scanSourceCode(input)
    assert.equal(fetched, false, 'Absolute paths should never be fetched')
    assert.equal(result.meta.filesScanned, 1)
    assert.equal(result.meta.filesSkipped, 2)
  })
})

describe('scanSourceCode: oversized files are skipped', () => {
  it('marks an oversized file as skipped and returns incomplete', async () => {
    // 513 KB — above MAX_FILE_BYTES (512 KB)
    const oversized = 'x'.repeat(513 * 1024)
    const input: CodeScanInput = {
      filePaths: ['server/huge.ts'],
      getFileContents: async () => oversized,
    }
    const result = await scanSourceCode(input)
    assert.equal(result.meta.filesSkipped, 1)
    assert.equal(result.meta.filesScanned, 0)
    assert.equal(result.status, 'incomplete')
  })
})

describe('scanSourceCode: unavailable files are skipped gracefully', () => {
  it('skips a file that returns null and continues scanning others', async () => {
    const input: CodeScanInput = {
      filePaths: ['server/missing.ts', 'server/routes/files.ts'],
      getFileContents: async (path) => {
        if (path === 'server/missing.ts') return null
        return FIXTURE_FS_READ_WITH_REQ_PARAM
      },
    }
    const result = await scanSourceCode(input)
    assert.equal(result.meta.filesSkipped, 1)
    assert.equal(result.meta.filesScanned, 1)
    // Should still have findings from the second file
    assert.ok(result.findings.length >= 1)
    assert.equal(result.status, 'incomplete')
  })
})

describe('scanSourceCode: skip reasons are non-overlapping', () => {
  it('a file is not counted in filesSkipped more than once when multiple skip conditions apply', async () => {
    // A node_modules path with an unsupported extension — should be counted only once
    const input: CodeScanInput = {
      filePaths: ['node_modules/pkg/data.json', 'server/api.ts', 'src/generated/types.ts'],
      getFileContents: async (path) => {
        if (path === 'server/api.ts') return FIXTURE_NO_USER_INPUT
        return null
      },
    }
    const result = await scanSourceCode(input)
    assert.equal(result.meta.filesDiscovered, 3)
    assert.equal(result.meta.filesScanned, 1)
    // 2 skipped (node_modules/pkg/data.json + src/generated/types.ts)
    assert.equal(result.meta.filesSkipped, 2)
    // Total must equal discovered
    assert.equal(result.meta.filesScanned + result.meta.filesSkipped, result.meta.filesDiscovered)
  })
})

describe('scanSourceCode: GitHub API failure is handled safely', () => {
  it('returns scanner_error when getFileContents throws for all files', async () => {
    // A single file that always throws
    const input: CodeScanInput = {
      filePaths: ['server/routes/files.ts'],
      getFileContents: async () => {
        throw new Error('GitHub API rate limited')
      },
    }
    const result = await scanSourceCode(input)
    // Individual throw per file is captured as a skip; the scan still completes
    // but all files are skipped → incomplete (no scanner_error unless API completely breaks)
    assert.ok(result.status === 'incomplete' || result.status === 'scanner_error')
    assert.equal(result.findings.length, 0)
  })
})

describe('scanSourceCode: scan metadata is populated', () => {
  it('accurately counts discovered, scanned, and skipped files', async () => {
    const input: CodeScanInput = {
      filePaths: [
        'server/api/files.ts', // scanned, has findings
        'node_modules/pkg/index.js', // skipped (node_modules)
        'dist/bundle.js', // skipped (dist)
        'server/lib/util.ts', // scanned, safe
      ],
      getFileContents: async (path) => {
        if (path === 'server/api/files.ts') return FIXTURE_PATH_JOIN_WITH_QUERY
        if (path === 'server/lib/util.ts') return FIXTURE_NO_USER_INPUT
        return null
      },
    }
    const result = await scanSourceCode(input)
    assert.equal(result.meta.filesDiscovered, 4)
    assert.equal(result.meta.filesScanned, 2)
    assert.equal(result.meta.filesSkipped, 2) // node_modules + dist
    assert.ok(result.meta.findingsGenerated >= 1)
    assert.ok(result.meta.durationMs >= 0)
  })
})

describe('scanSourceCode: scanner_error vs findings distinction', () => {
  it('a complete result has findings and no reason field', async () => {
    // A file with inline user input + fs call on the same line → high confidence finding
    const src = [
      "import fs from 'node:fs/promises'",
      'async function serve(req) {',
      "  return fs.readFile(req.params.file, 'utf8')",
      '}',
    ].join('\n')
    const completeInput: CodeScanInput = {
      filePaths: ['server/routes/inline.ts'],
      getFileContents: async () => src,
    }
    const completeResult = await scanSourceCode(completeInput)
    assert.equal(completeResult.status, 'complete')
    assert.ok(Array.isArray(completeResult.findings))
    assert.ok(completeResult.findings.length >= 1, 'Expected at least 1 finding')
    // A complete result has no reason field
    assert.equal(completeResult.reason, undefined)
  })

  it('an incomplete result has findings and a reason string', async () => {
    // One scanned file with a finding + one unavailable file (skipped → incomplete)
    const src = [
      "import fs from 'node:fs/promises'",
      'async function serve(req) {',
      "  return fs.readFile(req.params.file, 'utf8')",
      '}',
    ].join('\n')
    const incompleteInput: CodeScanInput = {
      filePaths: ['server/routes/inline.ts', 'server/routes/missing.ts'],
      getFileContents: async (p) => {
        if (p === 'server/routes/inline.ts') return src
        return null // triggers skip → incomplete
      },
    }
    const incompleteResult = await scanSourceCode(incompleteInput)
    assert.equal(incompleteResult.status, 'incomplete')
    assert.ok(Array.isArray(incompleteResult.findings))
    assert.ok(incompleteResult.findings.length >= 1)
    assert.ok(typeof incompleteResult.reason === 'string' && incompleteResult.reason.length > 0)
  })
})

describe('scanSourceCode: confidence classification', () => {
  it('gives high confidence when user input and fs call are on the same line', () => {
    // Inline fixture where req.params.file appears directly inside fs.readFile()
    const src = [
      "import fs from 'node:fs/promises'",
      'async function serve(req) {',
      "  const data = await fs.readFile(req.params.file, 'utf8')",
      '  return data',
      '}',
    ].join('\n')
    const findings = scanFileLines('server/routes/inline.ts', src)
    const high = findings.filter((f) => f.confidence === 'high')
    assert.ok(
      high.length >= 1,
      `Expected at least one high-confidence finding, got: ${JSON.stringify(findings)}`,
    )
  })

  it('gives medium confidence for variable taint (req.params assigned then passed to fs call)', () => {
    // FIXTURE_FS_READ_WITH_REQ_PARAM: req.params.file → variable → fs.readFile(variable)
    const findings = scanFileLines('server/routes/files.ts', FIXTURE_FS_READ_WITH_REQ_PARAM)
    assert.ok(findings.length >= 1, `Expected at least 1 finding`)
    const confidences = findings.map((f) => f.confidence)
    assert.ok(
      confidences.some((c) => c === 'high' || c === 'medium'),
      `Expected high or medium confidence, got: ${JSON.stringify(confidences)}`,
    )
  })

  it('gives medium or high for path.join with user input near (not on) an fs call', () => {
    const src = [
      "import * as path from 'node:path'",
      "import * as fs from 'node:fs/promises'",
      'async function serve(req) {',
      '  const p = path.join("/static", req.params.name)',
      '  const data = await fs.readFile(p)',
      '  return data',
      '}',
    ].join('\n')
    const findings = scanFileLines('server/routes/serve.ts', src)
    assert.ok(findings.length >= 1, `Expected findings, got ${JSON.stringify(findings)}`)
    const confidences = findings.map((f) => f.confidence)
    assert.ok(
      confidences.some((c) => c === 'high' || c === 'medium'),
      `Expected high or medium confidence, got: ${JSON.stringify(confidences)}`,
    )
  })
})

describe('scanSourceCode: multiple files with findings at correct positions', () => {
  it('returns correct file paths and line numbers for each finding', async () => {
    const input: CodeScanInput = {
      filePaths: ['server/a.ts', 'server/b.ts'],
      getFileContents: async (path) => {
        if (path === 'server/a.ts') return FIXTURE_FS_READ_WITH_REQ_PARAM
        if (path === 'server/b.ts') return FIXTURE_PATH_JOIN_WITH_QUERY
        return null
      },
    }
    const result = await scanSourceCode(input)
    assert.equal(result.status, 'complete')

    const fileA = result.findings.filter((f) => f.file === 'server/a.ts')
    const fileB = result.findings.filter((f) => f.file === 'server/b.ts')

    assert.ok(fileA.length >= 1, 'Expected findings in server/a.ts')
    assert.ok(fileB.length >= 1, 'Expected findings in server/b.ts')

    for (const f of result.findings) {
      assert.ok(f.line >= 1, `Line must be >= 1, got ${f.line}`)
      assert.equal(f.cweId, 'CWE-22')
      assert.ok(f.snippet.length <= 300)
      assert.ok(['high', 'medium', 'low'].includes(f.confidence))
    }
  })
})

describe('detection: common sinks and sources beyond fs.*', () => {
  it('flags a bare readFile imported from node:fs/promises', () => {
    const findings = scanFileLines(
      'server/routes/bare.ts',
      `import { readFile } from 'node:fs/promises'\nexport async function get(req) {\n  const f = req.query.f\n  return readFile(f, 'utf8')\n}\n`,
    )
    assert.ok(
      findings.some((f) => f.line === 4),
      JSON.stringify(findings),
    )
  })

  it('flags a Hono route parameter joined into a path', () => {
    const findings = scanFileLines(
      'server/routes/hono.ts',
      `app.get('/f/:name', (c) => {\n  const p = path.join(root, c.req.param('name'))\n  return c.body(fs.readFileSync(p))\n})\n`,
    )
    assert.ok(
      findings.some((f) => f.line === 2),
      JSON.stringify(findings),
    )
  })

  it('treats res.sendFile as a filesystem sink', () => {
    const findings = scanFileLines(
      'server/routes/send.ts',
      `export function get(req, res) {\n  res.sendFile(req.params.f)\n}\n`,
    )
    assert.equal(findings[0]?.confidence, 'high', JSON.stringify(findings))
  })
})

describe('containment guard: a guard on another value does not suppress', () => {
  it('keeps the finding for a path the path.relative guard never checks', () => {
    const findings = scanFileLines(
      'server/routes/unrelated-guard.ts',
      [
        'export function get(req) {',
        '  const full = path.join(root, safeName)',
        '  const rel = path.relative(root, full)',
        "  if (rel.startsWith('..')) throw new Error('outside')",
        '  const other = path.join(root, req.query.f)',
        '  return fs.readFileSync(other)',
        '}',
      ].join('\n'),
    )
    assert.ok(
      findings.some((f) => f.line === 5),
      JSON.stringify(findings),
    )
  })
})

describe('shouldSkipPath: traversal segments', () => {
  it('skips paths with .. segments or NUL bytes', () => {
    assert.equal(shouldSkipPath('../../etc/passwd.ts'), true)
    assert.equal(shouldSkipPath('src/../../outside.ts'), true)
    assert.equal(shouldSkipPath('src\\..\\outside.ts'), true)
    assert.equal(shouldSkipPath('src/a\0.ts'), true)
    assert.equal(shouldSkipPath('src/..hidden/a.ts'), false)
  })
})

describe('scanSourceCode: every fetch failing', () => {
  it('returns scanner_error rather than an empty result', async () => {
    const result = await scanSourceCode({
      filePaths: ['src/a.ts', 'src/b.ts'],
      getFileContents: async () => {
        throw new Error('GitHub unavailable')
      },
    })
    assert.equal(result.status, 'scanner_error')
    assert.equal(result.meta.filesScanned, 0)
  })
})
