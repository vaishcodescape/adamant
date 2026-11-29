/**
 * CWE-22 (Path Traversal) source-code scanner.
 *
 * Performs static pattern analysis on TypeScript/JavaScript files fetched from a
 * GitHub repository. A pattern match is a *candidate finding* — a suspicious
 * construct worth reviewing — not a confirmed exploitability verdict. The scanner
 * never executes repository code.
 *
 * Design mirrors the existing OSV scanner (server/security/scan.ts):
 *   - accepts a `getFileContents` callback so it is decoupled from live GitHub calls
 *   - returns a typed result with status ('complete' | 'incomplete' | 'scanner_error')
 *   - safe on network or parse failures: returns scanner_error rather than throwing
 *
 * Containment-guard suppression policy (security-correct):
 *   A finding is suppressed ONLY when the surrounding context contains a pattern that
 *   reliably establishes path containment. The only accepted pattern is:
 *
 *     path.relative(base, resolved) — result checked against '..' and/or isAbsolute:
 *       const rel = path.relative(root, full)
 *       if (rel.startsWith('..') || path.isAbsolute(rel)) throw …
 *
 *   This correctly handles the sibling-directory prefix attack (e.g. /base-evil vs /base)
 *   because it measures actual path displacement rather than string prefix matching.
 *
 *   Patterns that do NOT suppress on their own:
 *   - .startsWith() alone  — `/base-evil`.startsWith(`/base`) is true (sibling bypass)
 *   - path.normalize()     — normalises separators only, does not anchor to base
 *   - path.resolve()       — produces an absolute path, does not prove containment
 *   - path.join()          — joins segments, no containment semantics
 *   - .includes()          — not a reliable containment check
 *   - realpath/realpathSync + startsWith() — realpath resolves symlinks but does NOT
 *                            fix the sibling-directory prefix bypass; `/base-evil` still
 *                            passes `.startsWith('/base')` after realpath resolution.
 *                            Suppress only when realpath is combined with path.relative
 *                            and a boundary-aware check.
 *
 *   Pattern 1 (same-line user input + fs call) is NEVER suppressed.
 *   We cannot determine via line-window analysis that a nearby guard applies to the
 *   exact expression on that line without data-flow analysis. Confidence is downgraded
 *   to 'medium' when an unsafe guard is nearby; otherwise 'high'.
 *
 *   False positives are preferable to silently missed traversal candidates.
 */

/** Source-file extensions the scanner considers. Binary and generated files are skipped. */
const SUPPORTED_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs', '.jsx'])

/**
 * Directory segments whose presence anywhere in a path causes the file to be skipped.
 * Checked against each individual path segment to prevent false matches
 * (e.g. `src/models` must not match `node_modules`).
 */
const SKIP_DIR_SEGMENTS = new Set([
  'node_modules',
  'dist',
  'build',
  'out',
  '.next',
  '.nuxt',
  'coverage',
  '__generated__',
  'generated',
  '.turbo',
])

/** Maximum number of source files fetched per scan. Prevents runaway GitHub API usage. */
const MAX_FILES = 100

/** Maximum bytes read from a single source file. Oversized files are skipped. */
const MAX_FILE_BYTES = 512 * 1024 // 512 KB

/** Maximum source-file snippet length stored per finding (characters). */
const MAX_SNIPPET_CHARS = 300

/** Maximum concurrent GitHub API file fetches. */
const FETCH_CONCURRENCY = 10

/**
 * Lines to look before and after a suspicious line when checking for correlated signals.
 * A value of 5 means we look at the 5 lines before and 5 lines after.
 */
const CONTEXT_WINDOW = 5

export type CodeScanConfidence = 'high' | 'medium' | 'low'

/** A candidate CWE-22 pattern found in source code. Not a confirmed vulnerability. */
export interface CodeScanFinding {
  /** Always 'CWE-22' for this scanner. */
  readonly cweId: 'CWE-22'
  /** Repository-relative path, e.g. 'server/api/routes/files.ts'. Never starts with '/'. */
  readonly file: string
  /** 1-based line number where the suspicious pattern was found. */
  readonly line: number
  /**
   * Bounded, safe source snippet. Must not exceed MAX_SNIPPET_CHARS.
   * Never includes anything from outside the matched lines.
   */
  readonly snippet: string
  /**
   * How strongly the pattern suggests a real vulnerability.
   * high   — both user-controlled input and a file-system operation appear in the same
   *           expression without a visible unsafe guard nearby.
   * medium — user-controlled input flows into a path construction, or a user-controlled
   *          variable appears near (within CONTEXT_WINDOW lines of) a filesystem call,
   *          but the two signals are not on the same line; OR an unsafe guard pattern
   *          was detected that does not reliably establish containment (startsWith,
   *          normalize, resolve, or join alone).
   * low    — only indirect signals (suspicious path construction with a dynamic variable
   *          that is not visibly user-controlled, but whose source cannot be confirmed safe).
   */
  readonly confidence: CodeScanConfidence
  /** Short human-readable explanation of the suspicious pattern. */
  readonly description: string
}

export interface CodeScanResult {
  readonly status: 'complete' | 'incomplete' | 'scanner_error'
  /**
   * Populated on 'complete' and 'incomplete'; empty on 'scanner_error'.
   * 'incomplete' means some files were skipped, so the finding list may be partial.
   */
  readonly findings: readonly CodeScanFinding[]
  /** Human-readable explanation when status is not 'complete'. */
  readonly reason?: string | undefined
  readonly meta: {
    readonly filesDiscovered: number
    readonly filesScanned: number
    readonly filesSkipped: number
    readonly findingsGenerated: number
    readonly durationMs: number
  }
}

export interface CodeScanInput {
  /** Repository-relative paths to scan. The caller is responsible for discovery. */
  readonly filePaths: readonly string[]
  /**
   * Fetches a source file by repository-relative path.
   * Returns null when the file does not exist or is unavailable.
   * Throws on network/API errors (the scanner handles the throw).
   */
  readonly getFileContents: (path: string) => Promise<string | null>
}

// ---------------------------------------------------------------------------
// Detection patterns
// ---------------------------------------------------------------------------

/**
 * Sources: JavaScript/TypeScript names that commonly hold user-controlled input.
 * Matched as whole-word tokens inside expressions.
 */
const USER_INPUT_TOKENS =
  /\b(?:req|request|ctx|c|context)\.(?:params|query|body|headers?)\b|(?:params|query|searchParams|body)\[|\b(?:c|ctx|context)\.req\.(?:param|query|queries|header)\s*\(|\bsearchParams\.get\s*\(/

/**
 * File-system operations that read or write arbitrary paths.
 */
const FS_OPERATIONS =
  /\b(?:fs|fsp|fsPromises|promises)\.(?:readFile|readFileSync|writeFile|writeFileSync|appendFile|appendFileSync|createReadStream|createWriteStream|access|accessSync|stat|statSync|lstat|lstatSync|open|openSync|copyFile|copyFileSync|rename|renameSync|unlink|unlinkSync|mkdir|mkdirSync|rmdir|rmdirSync|rm|rmSync|readdir|readdirSync)\s*\(|(?<![\w$])(?:[\w$]+\.)?(?:readFile|readFileSync|writeFile|writeFileSync|appendFile|appendFileSync|createReadStream|createWriteStream|copyFile|copyFileSync|unlink|unlinkSync|readdir|readdirSync|sendFile|sendfile|download)\s*\(/

/**
 * The value a `path.relative(base, value)` call measures. Only a guard on the same value as
 * the suspicious line counts as containment for it.
 */
const RELATIVE_GUARD_SUBJECT = /\bpath\.relative\s*\(\s*([^,()]+),\s*([A-Za-z_$][\w$]*)\s*\)/

const IDENTIFIER = /(?<![\w$.])[A-Za-z_$][\w$]*/g

/** Names too common to tie a guard to a value: modules, keywords and globals. */
const NOT_A_VALUE = new Set([
  'path',
  'fs',
  'fsp',
  'fsPromises',
  'promises',
  'const',
  'let',
  'var',
  'return',
  'await',
  'new',
  'require',
  'process',
  '__dirname',
  '__filename',
])

const ASSIGNMENT = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(.*)$/

/**
 * Path-construction APIs that build a file path from their arguments.
 */
const PATH_CONSTRUCTION =
  /\bpath\.(?:join|resolve|normalize)\s*\(|(?<!\w)(?:__dirname|__filename)\s*\+|(?:basePath|rootPath|baseDir|rootDir|uploadDir|publicDir|staticDir)\s*\+/

/**
 * Unsafe guards — these appear in code that may intend containment, but each has a
 * known bypass or is insufficient on its own. Their presence lowers confidence rather
 * than suppressing the finding.
 *
 * - .startsWith()       : `/base-evil`.startsWith(`/base`) is true (sibling bypass)
 * - path.normalize()    : normalises separators, does not anchor to base
 * - path.resolve()      : produces an absolute path, does not check base prefix
 * - path.join()         : joins segments, does not check containment
 * - .includes()         : not a reliable containment check
 */
const UNSAFE_GUARD_PRESENT =
  /\.startsWith\s*\(|\.includes\s*\(|\bpath\.normalize\s*\(|\bpath\.resolve\s*\(|\bpath\.join\s*\(/

/**
 * A line that is a string literal only — variable assigned from a constant,
 * not from user input. Used to avoid flagging fully-static path constructions.
 */
const STATIC_ONLY_PATH_JOIN =
  /path\.(?:join|resolve)\s*\(\s*(?:__dirname|__filename)\s*,\s*['"` ][^'"` \r\n]*['"` ]\s*\)/

// ---------------------------------------------------------------------------
// Core analysis helpers
// ---------------------------------------------------------------------------

interface LineAnalysis {
  hasUserInput: boolean
  hasFsOp: boolean
  hasPathConstruction: boolean
}

function analyseLine(line: string): LineAnalysis {
  return {
    hasUserInput: USER_INPUT_TOKENS.test(line),
    hasFsOp: FS_OPERATIONS.test(line),
    hasPathConstruction: PATH_CONSTRUCTION.test(line),
  }
}

/** Returns a safe, bounded snippet from a line. Trims and caps at MAX_SNIPPET_CHARS. */
function safeSnippet(line: string): string {
  return line.trim().slice(0, MAX_SNIPPET_CHARS)
}

function safeDescription(pattern: string, detail: string): string {
  return `${pattern}: ${detail}`
}

/** Scan a context window [start, end] of lines for a given predicate. */
function windowAny(
  lines: readonly string[],
  center: number,
  before: number,
  after: number,
  predicate: (line: string) => boolean,
): boolean {
  const lo = Math.max(0, center - before)
  const hi = Math.min(lines.length - 1, center + after)
  for (let j = lo; j <= hi; j++) {
    if (j === center) continue // caller decides whether to include the center line
    const l = lines[j]
    if (l !== undefined && predicate(l)) return true
  }
  return false
}

/**
 * Checks whether a reliably SAFE containment guard appears within CONTEXT_WINDOW lines
 * of the suspicious expression.
 *
 * Returns 'relative' when BOTH of the following are found in the window:
 *   1. A `path.relative(…)` call.
 *   2. A boundary-aware check: `startsWith('..')` OR `path.isAbsolute(…)`.
 *
 * This is the established correct Node.js pattern. It correctly handles the
 * sibling-directory prefix attack because path.relative measures actual path
 * displacement rather than string prefix matching.
 *
 * Returns 'none' in all other cases — the finding is retained.
 *
 * IMPORTANT — what is NOT accepted as a safe guard:
 *   - realpath/realpathSync + startsWith: realpath resolves symlinks, but a subsequent
 *     startsWith check still suffers the sibling-prefix bypass. Suppress only when
 *     realpath is COMBINED with path.relative + boundary check.
 *   - startsWith alone, normalize, resolve, join, includes — all insufficient.
 *
 * NOTE: This function searches a line window and CANNOT perform data-flow analysis.
 * It only accepts a guard whose `path.relative` subject is named on the suspicious line, or
 * assigned in the window from a value named there, so a guard on an unrelated value nearby
 * does not silence it.
 * Pattern 1 (same-line user input + fs) is therefore NEVER suppressed by this function;
 * only Patterns 2–4 use it for suppression.
 */
function detectSafeContainment(lines: readonly string[], center: number): 'relative' | 'none' {
  const lo = Math.max(0, center - CONTEXT_WINDOW)
  const hi = Math.min(lines.length - 1, center + CONTEXT_WINDOW)

  const window = lines.slice(lo, hi + 1)
  const guards = window.flatMap((l) => {
    const m = RELATIVE_GUARD_SUBJECT.exec(l)
    return m?.[1] !== undefined && m[2] !== undefined ? [{ base: m[1].trim(), subject: m[2] }] : []
  })
  const bases = new Set(guards.map((g) => g.base))

  // The values the suspicious line names (less the guards' base directories), plus any
  // value the window derives from one of them, such as `abs = realpathSync(target)`.
  const names = new Set((lines[center] ?? '').match(IDENTIFIER) ?? [])
  for (const name of [...bases, ...NOT_A_VALUE]) names.delete(name)
  for (const l of window) {
    const m = ASSIGNMENT.exec(l)
    if (m?.[1] === undefined || m[2] === undefined) continue
    if ((m[2].match(IDENTIFIER) ?? []).some((name) => names.has(name))) names.add(m[1])
  }

  const hasRelative = guards.some((g) => names.has(g.subject))
  const hasBoundaryCheck = window.some(
    // The result of path.relative must be tested against '..' or isAbsolute
    (l) => /\.startsWith\s*\(\s*['"`]\.\./.test(l) || /\bpath\.isAbsolute\s*\(/.test(l),
  )

  return hasRelative && hasBoundaryCheck ? 'relative' : 'none'
}

/**
 * Returns true if any unsafe-but-insufficient guard appears in the context window.
 * Used to downgrade confidence rather than suppress the finding.
 */
function hasUnsafeGuardNearby(lines: readonly string[], center: number): boolean {
  return windowAny(lines, center, CONTEXT_WINDOW, CONTEXT_WINDOW, (l) =>
    UNSAFE_GUARD_PRESENT.test(l),
  )
}

// ---------------------------------------------------------------------------
// File-level scanner
// ---------------------------------------------------------------------------

export function scanFileLines(filePath: string, source: string): CodeScanFinding[] {
  const lines = source.split(/\r?\n/)
  const findings: CodeScanFinding[] = []
  // Track which line numbers already produced a finding so we don't double-report.
  const reportedLines = new Set<number>()

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? ''
    const lineNo = i + 1 // 1-based

    if (reportedLines.has(lineNo)) continue

    const a = analyseLine(line)

    // Skip lines that cannot have a traversal pattern
    if (!a.hasUserInput && !a.hasFsOp && !a.hasPathConstruction) continue

    // -----------------------------------------------------------------------
    // Pattern 1 (HIGH): user-controlled input + fs operation on the SAME line.
    //
    // This pattern is NEVER suppressed. Without data-flow analysis we cannot
    // establish that a guard found anywhere in the surrounding window applies
    // to the exact expression on this line. Confidence is downgraded to 'medium'
    // when an unsafe guard is nearby; otherwise 'high'.
    // -----------------------------------------------------------------------
    if (a.hasUserInput && a.hasFsOp) {
      const hasUnsafeGuard = hasUnsafeGuardNearby(lines, i)
      const confidence: CodeScanConfidence = hasUnsafeGuard ? 'medium' : 'high'

      findings.push({
        cweId: 'CWE-22',
        file: filePath,
        line: lineNo,
        snippet: safeSnippet(line),
        confidence,
        description: safeDescription(
          'Filesystem operation with user-controlled path',
          hasUnsafeGuard
            ? 'A guard is nearby but may not reliably prevent traversal (e.g. startsWith, normalize, resolve, or realpath+startsWith alone are insufficient). Verify that path containment is correct.'
            : 'User-controlled input passed directly to a filesystem operation without visible path containment.',
        ),
      })
      reportedLines.add(lineNo)
      continue
    }

    // -----------------------------------------------------------------------
    // Pattern 2 (HIGH/MEDIUM): user-controlled input + path construction on the
    // SAME line, with an fs operation within the context window.
    //
    // Suppressed only when path.relative + boundary check is detected nearby.
    // -----------------------------------------------------------------------
    if (a.hasUserInput && a.hasPathConstruction) {
      const safeGuard = detectSafeContainment(lines, i)

      if (safeGuard === 'relative') {
        // Suppress: reliable path.relative containment guard found.
        continue
      }

      const hasUnsafeGuard = hasUnsafeGuardNearby(lines, i)
      const hasNearbyFs = windowAny(lines, i, CONTEXT_WINDOW, CONTEXT_WINDOW, (l) =>
        FS_OPERATIONS.test(l),
      )

      // high: fs nearby AND no unsafe guard. medium: everything else.
      const confidence: CodeScanConfidence = hasNearbyFs && !hasUnsafeGuard ? 'high' : 'medium'

      findings.push({
        cweId: 'CWE-22',
        file: filePath,
        line: lineNo,
        snippet: safeSnippet(line),
        confidence,
        description: safeDescription(
          'User-controlled path construction',
          hasUnsafeGuard
            ? 'A guard is present near the path construction but may be insufficient (startsWith, normalize, resolve, or realpath+startsWith alone do not prevent traversal). Verify path containment.'
            : hasNearbyFs
              ? 'User-controlled input combined with path construction near a filesystem call without visible containment.'
              : 'User-controlled input passed to a path construction function. Verify the path cannot escape the intended directory.',
        ),
      })
      reportedLines.add(lineNo)
      continue
    }

    // -----------------------------------------------------------------------
    // Pattern 3 (MEDIUM): fs operation on this line, user-controlled input
    // appeared in the preceding CONTEXT_WINDOW lines (variable taint flow).
    //
    // Suppressed only when path.relative + boundary check is detected nearby.
    // -----------------------------------------------------------------------
    if (a.hasFsOp && !a.hasUserInput) {
      const hasNearbyUserInput = windowAny(lines, i, CONTEXT_WINDOW, 0, (l) =>
        USER_INPUT_TOKENS.test(l),
      )
      if (!hasNearbyUserInput) continue

      const safeGuard = detectSafeContainment(lines, i)
      if (safeGuard === 'relative') continue

      findings.push({
        cweId: 'CWE-22',
        file: filePath,
        line: lineNo,
        snippet: safeSnippet(line),
        confidence: 'medium',
        description: safeDescription(
          'Filesystem operation with nearby user-controlled input',
          'A user-controlled value was assigned in the preceding lines and may flow into this filesystem call without path containment.',
        ),
      })
      reportedLines.add(lineNo)
      continue
    }

    // -----------------------------------------------------------------------
    // Pattern 4 (LOW): fs operation + path construction, no visible user input,
    // but path construction uses dynamic (non-literal) arguments.
    //
    // Suppressed only when path.relative + boundary check is detected nearby.
    // -----------------------------------------------------------------------
    if (a.hasFsOp && a.hasPathConstruction && !a.hasUserInput) {
      if (STATIC_ONLY_PATH_JOIN.test(line)) continue // fully static — skip

      const safeGuard = detectSafeContainment(lines, i)
      if (safeGuard === 'relative') continue

      findings.push({
        cweId: 'CWE-22',
        file: filePath,
        line: lineNo,
        snippet: safeSnippet(line),
        confidence: 'low',
        description: safeDescription(
          'Dynamic path in filesystem operation',
          'A filesystem operation uses a dynamically constructed path whose origin could not be confirmed as server-controlled.',
        ),
      })
      reportedLines.add(lineNo)
    }
  }

  return findings
}

// ---------------------------------------------------------------------------
// File filtering
// ---------------------------------------------------------------------------

const SOURCE_FIRST = ['server/', 'src/', 'app/', 'api/', 'routes/']

/**
 * Product source before tests and docs, so the file cap spends its fetches on
 * the code a vulnerability is likely to be in.
 */
export function rankSourcePaths(paths: readonly string[]): string[] {
  const rank = (file: string): number => {
    const normalized = file.replace(/\\/g, '/').replace(/^\.\//, '')
    const lower = normalized.toLowerCase()
    if (
      lower.includes('/test/') ||
      lower.includes('/tests/') ||
      lower.includes('/__tests__/') ||
      lower.includes('.test.') ||
      lower.includes('.spec.') ||
      lower.startsWith('docs/') ||
      lower.includes('/docs/')
    ) {
      return 2
    }
    const preferred = SOURCE_FIRST.some(
      (prefix) =>
        lower === prefix.slice(0, -1) || lower.startsWith(prefix) || lower.includes(`/${prefix}`),
    )
    return preferred ? 0 : 1
  }
  return [...paths].sort((left, right) => rank(left) - rank(right) || left.localeCompare(right))
}

/** Returns true when the file should be skipped before fetching its contents. */
export function shouldSkipPath(filePath: string): boolean {
  if (!filePath) return true

  // Reject absolute paths (Unix-style or Windows drive-letter style)
  if (filePath.startsWith('/') || /^[A-Za-z]:[/\\]/.test(filePath)) return true

  // Reject paths that contain traversal segments, and skipped directories
  if (filePath.includes('\0')) return true
  const segments = filePath.split(/[/\\]/)
  for (const seg of segments) {
    if (seg === '..' || SKIP_DIR_SEGMENTS.has(seg)) return true
  }

  // Check extension
  const lastDot = filePath.lastIndexOf('.')
  if (lastDot < 0) return true
  const ext = filePath.slice(lastDot).toLowerCase()
  return !SUPPORTED_EXTENSIONS.has(ext)
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

/**
 * Scans the given source files for CWE-22 (Path Traversal) candidate patterns.
 *
 * Returns:
 * - 'complete'      — all files were scanned; findings may be empty.
 * - 'incomplete'    — some files were unavailable, oversized, or beyond the cap;
 *                     findings are partial.
 * - 'scanner_error' — an unrecoverable error prevented a trustworthy result.
 *
 * A finding is a *candidate* — a suspicious pattern — not a confirmed vulnerability.
 */
export async function scanSourceCode(input: CodeScanInput): Promise<CodeScanResult> {
  const startMs = Date.now()

  // Separate the input list into eligible (pass the filter) and pre-filtered (skip).
  const totalDiscovered = input.filePaths.length

  const eligiblePaths: string[] = []
  let preFilteredSkips = 0

  const seen = new Set<string>()
  for (const p of input.filePaths) {
    if (shouldSkipPath(p)) {
      preFilteredSkips += 1
      continue
    }
    if (seen.has(p)) continue // deduplicate without counting as a skip
    seen.add(p)
    eligiblePaths.push(p)
  }

  // Apply the per-scan file cap
  const toFetch = eligiblePaths.slice(0, MAX_FILES)
  const beyondCapSkips = eligiblePaths.length - toFetch.length

  let filesScanned = 0
  let fetchSkipped = 0
  let fetchErrors = 0
  const allFindings: CodeScanFinding[] = []
  let hadSkips = preFilteredSkips > 0 || beyondCapSkips > 0

  // Bounded concurrency: fetch FETCH_CONCURRENCY files at a time
  for (let i = 0; i < toFetch.length; i += FETCH_CONCURRENCY) {
    const batch = toFetch.slice(i, i + FETCH_CONCURRENCY)

    let results: Array<{ path: string; content: string | null; fetchError?: unknown }>

    try {
      results = await Promise.all(
        batch.map(async (path) => {
          try {
            const content = await input.getFileContents(path)
            return { path, content }
          } catch (fetchError) {
            return { path, content: null, fetchError }
          }
        }),
      )
    } catch (fatalError) {
      // Promise.all itself failed — guard defensively
      return {
        status: 'scanner_error',
        findings: [],
        reason: `Batch fetch failed: ${fatalError instanceof Error ? fatalError.message : String(fatalError)}`,
        meta: {
          filesDiscovered: totalDiscovered,
          filesScanned,
          filesSkipped: preFilteredSkips + beyondCapSkips + fetchSkipped,
          findingsGenerated: 0,
          durationMs: Date.now() - startMs,
        },
      }
    }

    for (const result of results) {
      if (result.fetchError !== undefined || result.content === null) {
        if (result.fetchError !== undefined) fetchErrors += 1
        fetchSkipped += 1
        hadSkips = true
        continue
      }

      // Enforce size limit before scanning
      if (result.content.length > MAX_FILE_BYTES) {
        fetchSkipped += 1
        hadSkips = true
        continue
      }

      try {
        const findings = scanFileLines(result.path, result.content)
        allFindings.push(...findings)
        filesScanned += 1
      } catch {
        // A parse error on one file should not abort the whole scan
        fetchSkipped += 1
        hadSkips = true
      }
    }
  }

  const totalSkipped = preFilteredSkips + beyondCapSkips + fetchSkipped

  // Every fetch failing is no result at all, not a clean one.
  if (toFetch.length > 0 && fetchErrors === toFetch.length) {
    return {
      status: 'scanner_error',
      findings: [],
      reason: 'None of the source files could be fetched.',
      meta: {
        filesDiscovered: totalDiscovered,
        filesScanned,
        filesSkipped: totalSkipped,
        findingsGenerated: 0,
        durationMs: Date.now() - startMs,
      },
    }
  }

  return {
    status: hadSkips ? 'incomplete' : 'complete',
    findings: allFindings,
    ...(hadSkips ? { reason: 'Some files were skipped or unavailable.' } : {}),
    meta: {
      filesDiscovered: totalDiscovered,
      filesScanned,
      filesSkipped: totalSkipped,
      findingsGenerated: allFindings.length,
      durationMs: Date.now() - startMs,
    },
  }
}
