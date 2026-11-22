import { createHash } from 'node:crypto'
import * as path from 'node:path'

/**
 * Bounded Patch Policy Engine (M3-4: Phase 1)
 *
 * Standalone, deterministic security policy engine for validating LLM-generated
 * patch candidates before they reach Git or touch a worktree.
 *
 * Enforces:
 * 1. Hard resource limits: <= 3 production files, <= 150 changed lines (churn).
 * 2. Strict protected file policy: tests, fixtures, CI, manifests, configs,
 *    security scanner, reproduction harness, oracle, and healing control code.
 * 3. Strict production allowlist: edits must target authorized production source trees.
 * 4. Filesystem & path security: rejects traversal (..), absolute paths, UNC,
 *    Windows drive letters, symlinks (120000), submodules (160000), renames,
 *    deletions, new files, mode changes, and binary patches.
 * 5. Deterministic canonical candidate hashing (SHA-256).
 */

export interface BoundedPatchLimits {
  readonly maxFiles: number
  readonly maxLines: number
  readonly previousCandidateHash?: string | null
}

export type BoundedPatchErrorCode =
  | 'ERR_INVALID_PATCH'
  | 'ERR_MAX_FILES_EXCEEDED'
  | 'ERR_MAX_LINES_EXCEEDED'
  | 'ERR_PROTECTED_FILE_TOUCHED'
  | 'ERR_NON_PRODUCTION_TARGET'
  | 'ERR_PATH_TRAVERSAL'
  | 'ERR_UNSAFE_FILE_MODE'
  | 'ERR_BINARY_PATCH'
  | 'ERR_IDENTICAL_CANDIDATE'

export interface BoundedPatchValidationError {
  readonly code: BoundedPatchErrorCode
  readonly message: string
  readonly path?: string | undefined
}

export interface BoundedPatchValidationResult {
  readonly valid: boolean
  readonly errors: readonly BoundedPatchValidationError[]
  readonly fileCount: number
  readonly changedLines: number
  readonly touchedFiles: readonly string[]
  readonly candidateHash: string | null
}

export const DEFAULT_BOUNDED_PATCH_LIMITS: BoundedPatchLimits = {
  maxFiles: 3,
  maxLines: 150,
}

/**
 * Protected file patterns: generated patches must NEVER modify, create, or delete
 * any file matching these patterns. Evaluated case-insensitively.
 */
export const BOUNDED_HEALING_PROTECTED_PATTERNS: readonly RegExp[] = [
  // 1. Tests, test runners, fixtures, test utilities
  /(^|\/)(__tests__|tests?|specs?)\//i,
  /\.(test|spec)\.[cm]?[jt]sx?$/i,
  /(^|\/)test_[^/]*\.py$/i,
  /_test\.(py|go)$/i,
  /(^|\/)conftest\.py$/i,
  /(^|\/)tests?\.rs$/i,
  /(^|\/)[^/]*Tests?\.(java|kt|cs)$/i,
  /(^|\/)(setupTests?|test[-_]setup)\.[cm]?[jt]sx?$/i,
  /(^|\/)(fixtures?|testdata)\//i,

  // 2. CI/CD workflows and automation
  /(^|\/)\.github\//i,
  /(^|\/)\.gitlab-ci(\.ya?ml)?$/i,
  /(^|\/)\.circleci\//i,
  /(^|\/)azure-pipelines(\.ya?ml)?$/i,
  /(^|\/)Jenkinsfile(\.[\w-]+)?$/i,
  /(^|\/)\.buildkite\//i,
  /(^|\/)bitbucket-pipelines(\.ya?ml)?$/i,

  // 3. Manifests, lockfiles, registries, package managers
  /(^|\/)(package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb)$/i,
  /(^|\/)(pnpm-workspace\.yaml|npm-shrinkwrap\.json|shrinkwrap\.yaml)$/i,
  /(^|\/)(requirements[^/]*\.txt|Pipfile(\.lock)?|pyproject\.toml|setup\.(py|cfg)|poetry\.lock)$/i,
  /(^|\/)(Gemfile(\.lock)?|composer\.(json|lock)|pom\.xml|build\.gradle(\.kts)?)$/i,
  /(^|\/)(Cargo\.(toml|lock)|go\.(mod|sum))$/i,
  /(^|\/)(\.npmrc|\.yarnrc|\.yarnrc\.ya?ml|\.pypirc|pip\.conf)$/i,

  // 4. Test runner configs, compiler, linter, database configs
  /(^|\/)((jest|vitest|playwright|cypress|karma)\.config|vitest\.workspace(\.config)?)\.([cm]?[jt]s|json|mjs|cjs)$/i,
  /(^|\/)\.mocharc(\.[a-z]+)?$/i,
  /(^|\/)pytest\.ini$/i,
  /(^|\/)[jt]sconfig(\.[\w-]+)?\.json$/i,
  /(^|\/)(drizzle\.config\.[cm]?[jt]s|vite\.config\.[cm]?[jt]s|webpack\.config\.[cm]?[jt]s)$/i,
  /(^|\/)(rollup\.config\.[cm]?[jt]s|turbopack.*|esbuild.*|babel\.config.*|\.babelrc.*)$/i,
  /(^|\/)(\.eslintrc.*|eslint\.config\.[cm]?[jt]s|\.eslintignore)$/i,
  /(^|\/)(\.prettierrc.*|prettier\.config\.[cm]?[jt]s|\.prettierignore)$/i,
  /(^|\/)(biome\.jsonc?|\.?ruff\.toml|\.flake8|\.?pylintrc|\.?mypy\.ini|\.golangci\.ya?ml)$/i,

  // 5. Container, deployment, environment assets
  /(^|\/)(Dockerfile.*|docker-compose.*|vercel\.json|netlify\.toml|fly\.toml|Procfile)$/i,
  /(^|\/)\.env(\..*)?$/i,

  // 6. Security Scanner, Reproduction Harness, Oracle Assets, Database Schemas & Migrations, Sandbox
  /(^|\/)server\/security\//i,
  /(^|\/)server\/worker\//i,
  /(^|\/)server\/sandbox\//i,
  /(^|\/)server\/db\//i,
  /(^|\/)SECURITY\.md$/i,

  // 7. Healing and enforcement infrastructure (MUST NOT weaken its own controls)
  /(^|\/)server\/agent\//i,

  // 8. Hidden metadata, IDEs, and documentation
  /(^|\/)\.git\//i,
  /(^|\/)\.agents\//i,
  /(^|\/)\.gemini\//i,
  /(^|\/)\.vscode\//i,
  /(^|\/)\.idea\//i,
  /(^|\/)docs\//i,
]

/**
 * Production source code extensions allowed for modifications.
 */
export const ALLOWED_SOURCE_EXTENSIONS: readonly string[] = [
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.py',
  '.go',
  '.rs',
  '.java',
  '.kt',
  '.cs',
  '.rb',
  '.php',
]

/**
 * Production source tree directories. Any candidate patch must target files
 * within these directories and have an allowed source extension.
 */
export const PRODUCTION_SOURCE_PATTERNS: readonly RegExp[] = [
  // Adamant Monorepo production paths
  /^server\/(api|orchestrator|shared|neon)\//i,
  /^packages\/(contract|desktop-contract)\/src\//i,
  /^apps\/desktop\/src\//i,

  // Customer / target repository standard production layouts
  /^src\//i,
  /^lib\//i,
  /^app\//i,
  /^packages\/[^/]+\/src\//i,
  /^(app|server|index|main)\.[a-z]+$/i,
]

/**
 * Evaluates whether a normalized relative path is a protected file.
 */
export function isProtectedPath(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, '/').replace(/^\/+/, '')
  return BOUNDED_HEALING_PROTECTED_PATTERNS.some((pattern) => pattern.test(normalized))
}

/**
 * Evaluates whether a normalized relative path is an eligible production source file.
 */
export function isAllowedProductionPath(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, '/').replace(/^\/+/, '')

  // 1. Must not be protected
  if (isProtectedPath(normalized)) {
    return false
  }

  // 2. Must have an allowed source code extension
  const ext = path.posix.extname(normalized).toLowerCase()
  if (!ALLOWED_SOURCE_EXTENSIONS.includes(ext)) {
    return false
  }

  // 3. Must reside within an allowed production source directory / entrypoint
  return PRODUCTION_SOURCE_PATTERNS.some((pattern) => pattern.test(normalized))
}

/**
 * Unquotes C-style escaped diff paths (e.g. `"a/path with spaces/file.ts"`).
 */
function unquotePath(raw: string): string {
  let text = raw.trim()
  if (text.startsWith('"') && text.endsWith('"') && text.length >= 2) {
    text = text.slice(1, -1)
    text = text.replace(
      /\\([abfnrtv"'\\]|[0-7]{1,3}|x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4})/g,
      (_, esc: string) => {
        if (/^[0-7]{1,3}$/.test(esc)) {
          return String.fromCharCode(parseInt(esc, 8))
        }
        if (/^x[0-9a-fA-F]{2}$/i.test(esc)) {
          return String.fromCharCode(parseInt(esc.slice(1), 16))
        }
        if (/^u[0-9a-fA-F]{4}$/i.test(esc)) {
          return String.fromCharCode(parseInt(esc.slice(1), 16))
        }
        switch (esc[0]) {
          case 'a':
            return '\x07'
          case 'b':
            return '\b'
          case 'f':
            return '\f'
          case 'n':
            return '\n'
          case 'r':
            return '\r'
          case 't':
            return '\t'
          case 'v':
            return '\v'
          case '"':
            return '"'
          case "'":
            return "'"
          case '\\':
            return '\\'
          default:
            return esc
        }
      },
    )
  }
  return text
}

/**
 * Windows reserved device names: CON, PRN, AUX, NUL, COM1-COM9, LPT1-LPT9.
 * Windows treats these as reserved devices regardless of extension (e.g. CON.ts, NUL.js).
 */
const WINDOWS_RESERVED_NAMES = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\..*)?$/i

/**
 * Windows 8.3 short-name alias pattern (Finding 4).
 * Windows generates short names consisting of 1 to 6 characters followed by ~ and digits (e.g. TESTS~1, test~1).
 */
const WINDOWS_8_3_ALIAS = /^[a-zA-Z0-9._-]{1,6}~[0-9]+/i

/**
 * Checks a raw path token for path traversal, absolute targets, UNC paths,
 * Windows drive letters, null bytes, colons, trailing dots, 8.3 aliases, and Windows reserved device names before prefix stripping.
 */
function checkPathSecurity(rawPath: string): { isTraversal: boolean; error?: string } {
  const unquoted = unquotePath(rawPath)

  if (
    unquoted.includes('\0') ||
    rawPath.includes('\0') ||
    rawPath.includes('\\0') ||
    rawPath.includes('\\x00') ||
    rawPath.includes('\\u0000')
  ) {
    return { isTraversal: true, error: 'Path contains null byte' }
  }

  // Check both raw unquoted path and path with git prefix (a/, b/, a\, b\) stripped
  const candidates: string[] = [unquoted]
  if (/^[ab][/\\\\]/i.test(unquoted)) {
    candidates.push(unquoted.slice(2))
  }

  for (const cand of candidates) {
    // Extract path before any tab-separated timestamp (Finding 5)
    const pathToken = cand.split('\t')[0]?.trim() ?? ''
    if (pathToken === '/dev/null') continue

    // UNC paths: \\server\share or //server/share
    if (/^[\\/]{2}/.test(pathToken)) {
      return { isTraversal: true, error: `UNC path is not permitted: ${unquoted}` }
    }

    // Windows drive paths: C:, C:\, C:/, D:, etc.
    if (/^[a-zA-Z]:([/\\].*)?$/i.test(pathToken)) {
      return {
        isTraversal: true,
        error: `Absolute Windows drive path is not permitted: ${unquoted}`,
      }
    }

    // Reject any remaining colon (NTFS Alternate Data Streams, legacy device specifiers, etc.) (Finding 3)
    if (pathToken.includes(':')) {
      return {
        isTraversal: true,
        error: `Colon character is not permitted in path: ${unquoted}`,
      }
    }

    // Absolute Unix / root paths: starts with / or \
    if (pathToken.startsWith('/') || pathToken.startsWith('\\')) {
      return { isTraversal: true, error: `Absolute path is not permitted: ${unquoted}` }
    }

    // Path traversal segments, reserved names, trailing dots, and 8.3 short names
    const segments = pathToken.split(/[/\\]+/)
    if (segments.includes('..')) {
      return { isTraversal: true, error: `Directory traversal (..) is not permitted: ${unquoted}` }
    }

    for (const segment of segments) {
      const trimmed = segment.trim()
      if (!trimmed || trimmed === '.' || trimmed === '..') continue

      // Finding 2: Reject path segments ending with a dot (Windows trailing dot evasion)
      if (trimmed.endsWith('.')) {
        return {
          isTraversal: true,
          error: `Path segment cannot end with a dot: ${unquoted}`,
        }
      }

      // Finding 4: Reject Windows 8.3 short-name aliases (e.g. test~1, TESTS~2)
      if (WINDOWS_8_3_ALIAS.test(trimmed)) {
        return {
          isTraversal: true,
          error: `Windows 8.3 short-name alias is not permitted: ${unquoted}`,
        }
      }

      // Finding SEC-06: Windows reserved device names
      if (WINDOWS_RESERVED_NAMES.test(trimmed)) {
        return {
          isTraversal: true,
          error: `Windows reserved device name is not permitted: ${unquoted}`,
        }
      }
    }
  }

  return { isTraversal: false }
}

/**
 * Helper to extract a quoted token from the beginning of a string, respecting escape characters.
 */
function extractQuotedToken(str: string): { token: string; rest: string } | null {
  if (!str.startsWith('"')) return null
  let escaped = false
  for (let i = 1; i < str.length; i++) {
    const ch = str[i]
    if (escaped) {
      escaped = false
      continue
    }
    if (ch === '\\') {
      escaped = true
      continue
    }
    if (ch === '"') {
      return {
        token: str.slice(0, i + 1),
        rest: str.slice(i + 1).trim(),
      }
    }
  }
  return null
}

/**
 * Strips git standard prefixes (`a/`, `b/`) and normalizes path separators.
 */
function cleanGitPath(rawPath: string): string | null {
  const unquoted = unquotePath(rawPath)
  if (unquoted === '/dev/null' || unquoted === '') {
    return null
  }

  // Handle tab-separated diff -u timestamps
  const pathToken = unquoted.split('\t')[0]?.trim() ?? ''
  if (pathToken === '/dev/null' || pathToken === '') {
    return null
  }

  let cleaned = pathToken
  if (cleaned.startsWith('a/') || cleaned.startsWith('b/')) {
    cleaned = cleaned.slice(2)
  } else if (cleaned.startsWith('a\\') || cleaned.startsWith('b\\')) {
    cleaned = cleaned.slice(2)
  }

  // Normalize separators to forward slash
  cleaned = cleaned.replace(/\\/g, '/').replace(/\/+/g, '/')
  if (cleaned.startsWith('/')) {
    cleaned = cleaned.slice(1)
  }
  return path.posix.normalize(cleaned)
}

/**
 * Parses header paths from diff --git line.
 */
function parseDiffGitHeader(line: string): { rawFrom: string; rawTo: string } | null {
  const rest = line.slice('diff --git '.length).trim()
  if (!rest) return null

  // If paths are quoted: diff --git "a/..." "b/..."
  if (rest.startsWith('"')) {
    const first = extractQuotedToken(rest)
    if (!first) return null
    const rawFrom = first.token
    const afterFirst = first.rest
    if (!afterFirst) return null
    let rawTo: string
    if (afterFirst.startsWith('"')) {
      const second = extractQuotedToken(afterFirst)
      if (!second) return null
      rawTo = second.token
    } else {
      rawTo = afterFirst.split(/\s+/)[0] ?? ''
    }
    return { rawFrom, rawTo }
  }

  // Unquoted: paths separated by space (a/... b/...)
  const parts = rest.split(/\s+/)
  if (parts.length < 2) return null
  return { rawFrom: parts[0] ?? '', rawTo: parts[1] ?? '' }
}

interface ParsedFileSection {
  source: 'diff-git' | 'plain'
  headerFrom: string | null
  headerTo: string | null
  normalizedPath: string | null
  registeredTarget: string | null
  addedLines: number
  removedLines: number
  hasHunks: boolean
}

/**
 * Validates a patch candidate against the Bounded Healing Contract.
 *
 * Deterministic, pure function: does not perform network, filesystem, or git operations.
 */
export function validateBoundedPatch(
  patch: string,
  limits?: Partial<BoundedPatchLimits>,
): BoundedPatchValidationResult {
  const maxFiles = limits?.maxFiles ?? DEFAULT_BOUNDED_PATCH_LIMITS.maxFiles
  const maxLines = limits?.maxLines ?? DEFAULT_BOUNDED_PATCH_LIMITS.maxLines
  const errors: BoundedPatchValidationError[] = []

  // 1. Check for empty or whitespace-only patch
  if (!patch || patch.trim().length === 0) {
    return {
      valid: false,
      errors: [
        {
          code: 'ERR_INVALID_PATCH',
          message: 'Patch is empty or contains only whitespace',
        },
      ],
      fileCount: 0,
      changedLines: 0,
      touchedFiles: [],
      candidateHash: null,
    }
  }

  // Canonicalize line endings (CRLF -> LF) and ensure terminal newline
  const canonicalPatch = patch.replace(/\r\n?/g, '\n').endsWith('\n')
    ? patch.replace(/\r\n?/g, '\n')
    : `${patch.replace(/\r\n?/g, '\n')}\n`

  // Compute canonical SHA-256 candidate hash
  const candidateHash = createHash('sha256').update(canonicalPatch, 'utf8').digest('hex')

  // Check for identical candidate replay
  if (limits?.previousCandidateHash && candidateHash === limits.previousCandidateHash) {
    errors.push({
      code: 'ERR_IDENTICAL_CANDIDATE',
      message: 'Candidate patch is identical to previous attempt',
    })
  }

  const lines = canonicalPatch.split('\n')
  // Remove terminal empty line created by split on trailing newline
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop()
  }

  // 2. Fast check: Binary patch detection
  for (const line of lines) {
    if (line.startsWith('GIT binary patch') || /^Binary files .* differ$/i.test(line)) {
      errors.push({
        code: 'ERR_BINARY_PATCH',
        message: 'Binary patches are not permitted in bounded security healing',
      })
      return {
        valid: false,
        errors,
        fileCount: 0,
        changedLines: 0,
        touchedFiles: [],
        candidateHash,
      }
    }
  }

  // 3. State machine parser for diff hunks and file blocks
  const fileSections: ParsedFileSection[] = []
  const touchedFilesSet = new Set<string>()
  let currentSection: ParsedFileSection | null = null
  let totalHunksFound = 0
  let totalChangedLines = 0

  // Hunk state tracking (SEC-04)
  let inHunk = false
  let expectedOld = 0
  let expectedNew = 0
  let hunkOldRemaining = 0
  let hunkNewRemaining = 0

  const registerTouchedFile = (targetPath: string) => {
    if (touchedFilesSet.has(targetPath)) {
      errors.push({
        code: 'ERR_INVALID_PATCH',
        message: `Duplicate file section in diff: ${targetPath}`,
        path: targetPath,
      })
    } else {
      touchedFilesSet.add(targetPath)
    }
  }

  const checkAndCloseHunk = (contextReason: string) => {
    if (!inHunk) return
    if (hunkOldRemaining !== 0 || hunkNewRemaining !== 0) {
      errors.push({
        code: 'ERR_INVALID_PATCH',
        message: `Truncated diff hunk before ${contextReason}: expected ${expectedOld} old lines (${hunkOldRemaining} remaining) and ${expectedNew} new lines (${hunkNewRemaining} remaining)`,
        ...(currentSection?.normalizedPath ? { path: currentSection.normalizedPath } : {}),
      })
    }
    inHunk = false
    hunkOldRemaining = 0
    hunkNewRemaining = 0
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (line === undefined) continue

    // -------------------------------------------------------------------------
    // Hunk Content State Priority (SEC-04)
    // When inside an active hunk, hunk line prefixes (+, -, ' ', \) take absolute
    // precedence over file-header syntax so that deleted/added lines containing
    // '--- ' or other diff-like content are correctly counted and not misparsed.
    // -------------------------------------------------------------------------
    if (inHunk && currentSection) {
      if (line.startsWith('diff --git ') || line.startsWith('@@')) {
        checkAndCloseHunk(line.startsWith('@@') ? 'next hunk header' : 'next file header')
        // Falls through to header processing below
      } else if (line.startsWith('+')) {
        if (hunkNewRemaining <= 0) {
          errors.push({
            code: 'ERR_INVALID_PATCH',
            message: `Malformed hunk: contains more added lines than declared in hunk header (${expectedNew})`,
            ...(currentSection.normalizedPath ? { path: currentSection.normalizedPath } : {}),
          })
        } else {
          hunkNewRemaining -= 1
        }
        currentSection.addedLines += 1
        totalChangedLines += 1
        if (hunkOldRemaining === 0 && hunkNewRemaining === 0) {
          inHunk = false
        }
        continue
      } else if (line.startsWith('-')) {
        // Crucial for SEC-04: deleted lines starting with '--- ' or '--' are handled here!
        if (hunkOldRemaining <= 0) {
          errors.push({
            code: 'ERR_INVALID_PATCH',
            message: `Malformed hunk: contains more deleted lines than declared in hunk header (${expectedOld})`,
            ...(currentSection.normalizedPath ? { path: currentSection.normalizedPath } : {}),
          })
        } else {
          hunkOldRemaining -= 1
        }
        currentSection.removedLines += 1
        totalChangedLines += 1
        if (hunkOldRemaining === 0 && hunkNewRemaining === 0) {
          inHunk = false
        }
        continue
      } else if (line.startsWith(' ')) {
        // Context line
        if (hunkOldRemaining <= 0 && hunkNewRemaining <= 0) {
          errors.push({
            code: 'ERR_INVALID_PATCH',
            message: 'Malformed hunk: contains more context lines than declared in hunk header',
            ...(currentSection.normalizedPath ? { path: currentSection.normalizedPath } : {}),
          })
        } else {
          if (hunkOldRemaining > 0) hunkOldRemaining -= 1
          if (hunkNewRemaining > 0) hunkNewRemaining -= 1
        }
        if (hunkOldRemaining === 0 && hunkNewRemaining === 0) {
          inHunk = false
        }
        continue
      } else if (line.startsWith('\\')) {
        // Context indicator, e.g. "\ No newline at end of file"
        continue
      } else if (line === '') {
        // Empty context line
        if (hunkOldRemaining > 0 || hunkNewRemaining > 0) {
          if (hunkOldRemaining > 0) hunkOldRemaining -= 1
          if (hunkNewRemaining > 0) hunkNewRemaining -= 1
          if (hunkOldRemaining === 0 && hunkNewRemaining === 0) {
            inHunk = false
          }
        } else {
          inHunk = false
        }
        continue
      } else {
        // Unexpected character inside hunk -> malformed diff
        errors.push({
          code: 'ERR_INVALID_PATCH',
          message: `Invalid line in diff hunk: ${line.slice(0, 60)}`,
          ...(currentSection.normalizedPath ? { path: currentSection.normalizedPath } : {}),
        })
        inHunk = false
        continue
      }
    }

    // -------------------------------------------------------------------------
    // Header Processing (when !inHunk)
    // -------------------------------------------------------------------------

    // Header: diff --git a/... b/...
    if (line.startsWith('diff --git ')) {
      checkAndCloseHunk('diff --git')
      const parsed = parseDiffGitHeader(line)
      if (!parsed) {
        errors.push({
          code: 'ERR_INVALID_PATCH',
          message: `Malformed diff --git header: ${line}`,
        })
        continue
      }

      // Path security check on raw headers
      const secFrom = checkPathSecurity(parsed.rawFrom)
      if (secFrom.isTraversal) {
        errors.push({
          code: 'ERR_PATH_TRAVERSAL',
          message: secFrom.error ?? `Invalid path: ${parsed.rawFrom}`,
          path: parsed.rawFrom,
        })
      }
      const secTo = checkPathSecurity(parsed.rawTo)
      if (secTo.isTraversal) {
        errors.push({
          code: 'ERR_PATH_TRAVERSAL',
          message: secTo.error ?? `Invalid path: ${parsed.rawTo}`,
          path: parsed.rawTo,
        })
      }

      const cleanFrom = cleanGitPath(parsed.rawFrom)
      const cleanTo = cleanGitPath(parsed.rawTo)
      const targetPath = cleanTo ?? cleanFrom

      if (targetPath) {
        registerTouchedFile(targetPath)
      }

      currentSection = {
        source: 'diff-git',
        headerFrom: cleanFrom,
        headerTo: cleanTo,
        normalizedPath: targetPath,
        registeredTarget: targetPath,
        addedLines: 0,
        removedLines: 0,
        hasHunks: false,
      }
      fileSections.push(currentSection)
      continue
    }

    // Header: --- a/... (plain diff header or standard header after diff --git)
    if (line.startsWith('--- ')) {
      checkAndCloseHunk('---')
      const rawPath = line.slice(4).trim()
      const unquoted = unquotePath(rawPath)
      const pathToken = unquoted.split('\t')[0]?.trim() ?? ''

      if (pathToken === '/dev/null') {
        errors.push({
          code: 'ERR_UNSAFE_FILE_MODE',
          message: 'New file creation is not permitted in bounded security healing',
        })
      } else {
        const sec = checkPathSecurity(rawPath)
        if (sec.isTraversal) {
          errors.push({
            code: 'ERR_PATH_TRAVERSAL',
            message: sec.error ?? `Invalid path: ${rawPath}`,
            path: rawPath,
          })
        }
      }
      const clean = cleanGitPath(rawPath)

      // Plain diff file section detection (SEC-05)
      if (
        !currentSection ||
        currentSection.hasHunks ||
        (currentSection.source === 'plain' && currentSection.headerTo !== null)
      ) {
        currentSection = {
          source: 'plain',
          headerFrom: clean,
          headerTo: null,
          normalizedPath: clean,
          registeredTarget: null,
          addedLines: 0,
          removedLines: 0,
          hasHunks: false,
        }
        fileSections.push(currentSection)
      } else {
        currentSection.headerFrom = clean
      }
      continue
    }

    // Header: +++ b/...
    if (line.startsWith('+++ ')) {
      const rawPath = line.slice(4).trim()
      const unquoted = unquotePath(rawPath)
      const pathToken = unquoted.split('\t')[0]?.trim() ?? ''

      if (pathToken === '/dev/null') {
        errors.push({
          code: 'ERR_UNSAFE_FILE_MODE',
          message: 'File deletion is not permitted in bounded security healing',
          ...(currentSection?.headerFrom ? { path: currentSection.headerFrom } : {}),
        })
      } else {
        const sec = checkPathSecurity(rawPath)
        if (sec.isTraversal) {
          errors.push({
            code: 'ERR_PATH_TRAVERSAL',
            message: sec.error ?? `Invalid path: ${rawPath}`,
            path: rawPath,
          })
        }
      }
      const clean = cleanGitPath(rawPath)

      if (!currentSection || currentSection.hasHunks) {
        errors.push({
          code: 'ERR_INVALID_PATCH',
          message: `Malformed diff header: +++ found without preceding file header: ${line}`,
          ...(clean ? { path: clean } : {}),
        })
        currentSection = {
          source: 'plain',
          headerFrom: null,
          headerTo: clean,
          normalizedPath: clean,
          registeredTarget: clean,
          addedLines: 0,
          removedLines: 0,
          hasHunks: false,
        }
        fileSections.push(currentSection)
        if (clean) registerTouchedFile(clean)
        continue
      }

      currentSection.headerTo = clean
      const targetPath = clean ?? currentSection.headerFrom
      currentSection.normalizedPath = targetPath

      if (targetPath) {
        if (currentSection.registeredTarget === null) {
          // Plain diff: register target path and check for duplicate sections! (SEC-05)
          registerTouchedFile(targetPath)
          currentSection.registeredTarget = targetPath
        } else if (targetPath !== currentSection.registeredTarget) {
          // Path changed between diff --git and +++
          registerTouchedFile(targetPath)
          currentSection.registeredTarget = targetPath
        }
      }
      continue
    }

    // Unsafe mode and rename detection
    if (line.startsWith('new file mode ')) {
      const mode = line.slice('new file mode '.length).trim()
      const filePath = currentSection?.normalizedPath
      if (mode.includes('120000')) {
        errors.push({
          code: 'ERR_UNSAFE_FILE_MODE',
          message: 'Symlinks (mode 120000) are strictly forbidden',
          ...(filePath ? { path: filePath } : {}),
        })
      } else {
        errors.push({
          code: 'ERR_UNSAFE_FILE_MODE',
          message: 'New file creation is not permitted in bounded security healing',
          ...(filePath ? { path: filePath } : {}),
        })
      }
      continue
    }

    if (line.startsWith('deleted file mode ')) {
      errors.push({
        code: 'ERR_UNSAFE_FILE_MODE',
        message: 'File deletion is not permitted in bounded security healing',
        ...(currentSection?.normalizedPath ? { path: currentSection.normalizedPath } : {}),
      })
      continue
    }

    if (line.startsWith('rename from ') || line.startsWith('rename to ')) {
      const rawRename = line.slice(line.indexOf(' ') + 5).trim()
      const sec = checkPathSecurity(rawRename)
      if (sec.isTraversal) {
        errors.push({
          code: 'ERR_PATH_TRAVERSAL',
          message: sec.error ?? `Invalid rename path: ${rawRename}`,
          path: rawRename,
        })
      }
      const clean = cleanGitPath(rawRename)
      if (clean) registerTouchedFile(clean)
      errors.push({
        code: 'ERR_UNSAFE_FILE_MODE',
        message: 'File renaming is not permitted in bounded security healing',
        ...(clean ? { path: clean } : {}),
      })
      continue
    }

    if (line.startsWith('copy from ') || line.startsWith('copy to ')) {
      errors.push({
        code: 'ERR_UNSAFE_FILE_MODE',
        message: 'File copying is not permitted in bounded security healing',
        ...(currentSection?.normalizedPath ? { path: currentSection.normalizedPath } : {}),
      })
      continue
    }

    if (line.startsWith('old mode ') || line.startsWith('new mode ')) {
      const mode = line.slice(line.indexOf('mode ') + 5).trim()
      if (mode.includes('120000')) {
        errors.push({
          code: 'ERR_UNSAFE_FILE_MODE',
          message: 'Symlink mode 120000 is strictly forbidden',
          ...(currentSection?.normalizedPath ? { path: currentSection.normalizedPath } : {}),
        })
      } else {
        errors.push({
          code: 'ERR_UNSAFE_FILE_MODE',
          message: 'File mode changes are not permitted in bounded security healing',
          ...(currentSection?.normalizedPath ? { path: currentSection.normalizedPath } : {}),
        })
      }
      continue
    }

    if (/^index [0-9a-f]+\.\.[0-9a-f]+.*1[26]0000/i.test(line)) {
      errors.push({
        code: 'ERR_UNSAFE_FILE_MODE',
        message: 'Symlinks or submodules (modes 120000/160000) are strictly forbidden',
        ...(currentSection?.normalizedPath ? { path: currentSection.normalizedPath } : {}),
      })
      continue
    }

    // Ignore other metadata lines
    if (
      line.startsWith('index ') ||
      line.startsWith('similarity index ') ||
      line.startsWith('dissimilarity index ')
    ) {
      continue
    }

    // Hunk Header: @@ -L,S +L,S @@
    if (line.startsWith('@@')) {
      checkAndCloseHunk('@@')
      const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line)
      if (!match) {
        errors.push({
          code: 'ERR_INVALID_PATCH',
          message: `Malformed hunk header: ${line}`,
          ...(currentSection?.normalizedPath ? { path: currentSection.normalizedPath } : {}),
        })
        inHunk = false
        continue
      }
      if (!currentSection) {
        errors.push({
          code: 'ERR_INVALID_PATCH',
          message: 'Hunk header found without preceding file header',
        })
        continue
      }

      // Finding 1: Ensure currentSection has a valid, complete target header before accepting hunk
      if (currentSection.headerTo === null || currentSection.registeredTarget === null) {
        errors.push({
          code: 'ERR_INVALID_PATCH',
          message: `Incomplete file header: hunk found without preceding target header (+++) for ${currentSection.headerFrom ?? 'unknown'}`,
          ...(currentSection.headerFrom ? { path: currentSection.headerFrom } : {}),
        })
        if (currentSection.headerFrom && currentSection.registeredTarget === null) {
          registerTouchedFile(currentSection.headerFrom)
          currentSection.registeredTarget = currentSection.headerFrom
        }
      }

      expectedOld = match[2] !== undefined ? parseInt(match[2], 10) : 1
      expectedNew = match[4] !== undefined ? parseInt(match[4], 10) : 1
      hunkOldRemaining = expectedOld
      hunkNewRemaining = expectedNew

      inHunk = true
      totalHunksFound += 1
      currentSection.hasHunks = true
      continue
    }

    // Any other line outside a hunk is unrecognized / invalid
    errors.push({
      code: 'ERR_INVALID_PATCH',
      message: `Unrecognized line outside diff hunk: ${line.slice(0, 60)}`,
      ...(currentSection?.normalizedPath ? { path: currentSection.normalizedPath } : {}),
    })
  }

  // Close any open hunk at end of patch
  checkAndCloseHunk('end of patch')

  // Check that each file section is complete and contains at least one valid hunk (Finding 1)
  for (const section of fileSections) {
    if (!section.headerTo || !section.registeredTarget) {
      errors.push({
        code: 'ERR_INVALID_PATCH',
        message: `Incomplete file section: missing target header (+++) for ${section.headerFrom ?? 'unknown'}`,
        ...(section.normalizedPath ? { path: section.normalizedPath } : {}),
      })
      if (section.headerFrom && !section.registeredTarget) {
        registerTouchedFile(section.headerFrom)
        section.registeredTarget = section.headerFrom
      }
    }
    if (!section.hasHunks) {
      errors.push({
        code: 'ERR_INVALID_PATCH',
        message: `File section contains no valid diff hunks: ${section.normalizedPath ?? 'unknown'}`,
        ...(section.normalizedPath ? { path: section.normalizedPath } : {}),
      })
    }
  }

  // 4. Verify that hunks exist and belong to valid files
  if (totalHunksFound === 0) {
    errors.push({
      code: 'ERR_INVALID_PATCH',
      message: 'Patch contains no valid diff hunks',
    })
  }

  const touchedFiles = Array.from(touchedFilesSet).filter(Boolean)
  const fileCount = touchedFiles.length

  // Invariant 3: A patch containing hunks cannot return fileCount: 0
  if (totalHunksFound > 0 && fileCount === 0) {
    errors.push({
      code: 'ERR_INVALID_PATCH',
      message: 'Patch contains hunks but no valid file targets could be resolved',
    })
  }

  // 5. Check limit: File count (max 3 files)
  if (fileCount > maxFiles) {
    errors.push({
      code: 'ERR_MAX_FILES_EXCEEDED',
      message: `Patch touches ${fileCount} files, exceeding bounded limit of ${maxFiles}`,
    })
  }

  // 6. Check limit: Line churn budget (max 150 changed lines)
  if (totalChangedLines > maxLines) {
    errors.push({
      code: 'ERR_MAX_LINES_EXCEEDED',
      message: `Patch contains ${totalChangedLines} changed lines (additions + deletions), exceeding bounded limit of ${maxLines}`,
    })
  }

  // 7. Check file policies for each touched path
  for (const filePath of touchedFiles) {
    // Check against protected file patterns
    if (isProtectedPath(filePath)) {
      errors.push({
        code: 'ERR_PROTECTED_FILE_TOUCHED',
        message: `Protected file cannot be modified: ${filePath}`,
        path: filePath,
      })
      continue
    }

    // Check against production source allowlist
    if (!isAllowedProductionPath(filePath)) {
      errors.push({
        code: 'ERR_NON_PRODUCTION_TARGET',
        message: `File is not in the allowed production source tree: ${filePath}`,
        path: filePath,
      })
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    fileCount,
    changedLines: totalChangedLines,
    touchedFiles,
    candidateHash,
  }
}
