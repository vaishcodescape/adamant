import { mapLimit } from '../shared/concurrency.ts'
import { type LockedPackage } from './lockfiles.ts'

/** Advisory detail fetches in flight at once. A slow one holds only its own lane. */
const ADVISORY_CONCURRENCY = 8

export { type LockedPackage }

export type VulnerabilitySeverity = 'critical' | 'high' | 'moderate' | 'low'

export interface OsvFinding {
  readonly advisoryId: string
  readonly cveAliases: readonly string[]
  readonly packageName: string
  readonly installedVersion: string
  readonly severity: VulnerabilitySeverity
  readonly summary: string
  readonly fixedVersion: string | null
}

export interface OsvQueryResult {
  readonly status: 'complete' | 'incomplete'
  readonly findings: readonly OsvFinding[]
  readonly error?: string
}

export interface Semver {
  major: number
  minor: number
  patch: number
  prerelease?: string | undefined
  build?: string | undefined
}

const PACKAGE_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/

export function parseSemver(v: string): Semver | null {
  const clean = v.trim().replace(/^[v^~>=<]+/, '')
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/.exec(clean)
  if (!match) return null
  return {
    major: parseInt(match[1] ?? '0', 10),
    minor: parseInt(match[2] ?? '0', 10),
    patch: parseInt(match[3] ?? '0', 10),
    prerelease: match[4],
    ...(match[5] !== undefined ? { build: match[5] } : {}),
  }
}

/** `v1.2.3` and `1.2.3` become the spelling a vulnerability heal is allowed to install. */
export function canonicalPackageVersion(value: string): string | null {
  const parsed = parseSemver(value)
  if (!parsed) return null
  const version = `${String(parsed.major)}.${String(parsed.minor)}.${String(parsed.patch)}${
    parsed.prerelease ? `-${parsed.prerelease}` : ''
  }${parsed.build ? `+${parsed.build}` : ''}`
  return PACKAGE_VERSION.test(version) ? version : null
}

/** Numeric prerelease identifiers compare as numbers: `beta.10` is newer than `beta.2`. */
function comparePrerelease(a: string, b: string): number {
  const left = a.split('.')
  const right = b.split('.')
  const length = Math.max(left.length, right.length)
  for (let index = 0; index < length; index += 1) {
    const partA = left[index]
    const partB = right[index]
    if (partA === undefined) return -1
    if (partB === undefined) return 1
    const numericA = /^[0-9]+$/.test(partA)
    const numericB = /^[0-9]+$/.test(partB)
    if (numericA && numericB) {
      const diff = Number(partA) - Number(partB)
      if (diff !== 0) return diff
      continue
    }
    if (numericA !== numericB) return numericA ? -1 : 1
    if (partA !== partB) return partA < partB ? -1 : 1
  }
  return 0
}

export function compareSemver(aStr: string, bStr: string): number {
  const a = parseSemver(aStr)
  const b = parseSemver(bStr)
  if (!a || !b) return aStr.localeCompare(bStr)

  if (a.major !== b.major) return a.major - b.major
  if (a.minor !== b.minor) return a.minor - b.minor
  if (a.patch !== b.patch) return a.patch - b.patch

  if (!a.prerelease && b.prerelease) return 1
  if (a.prerelease && !b.prerelease) return -1
  if (a.prerelease && b.prerelease) return comparePrerelease(a.prerelease, b.prerelease)

  return 0
}

interface OsvEvent {
  introduced?: string
  fixed?: string
  last_affected?: string
  limit?: string
}

interface OsvRange {
  type: string
  events: OsvEvent[]
}

interface OsvAffected {
  package?: {
    name?: string
    ecosystem?: string
  }
  ranges?: OsvRange[]
  versions?: string[]
}

export interface OsvVulnerability {
  id: string
  modified?: string
  summary?: string
  details?: string
  aliases?: string[]
  database_specific?: {
    severity?: string
    [key: string]: unknown
  }
  severity?: Array<{
    type?: string
    score?: string
  }>
  affected?: OsvAffected[]
}

interface OsvBatchResult {
  vulns?: OsvVulnerability[]
  next_page_token?: string
}

interface OsvBatchResponse {
  results?: OsvBatchResult[]
}

export function parseSeverity(vuln: OsvVulnerability): VulnerabilitySeverity {
  const dbSev = vuln.database_specific?.severity?.toUpperCase()
  if (dbSev === 'CRITICAL') return 'critical'
  if (dbSev === 'HIGH') return 'high'
  if (dbSev === 'MODERATE' || dbSev === 'MEDIUM') return 'moderate'
  if (dbSev === 'LOW') return 'low'

  if (vuln.severity && Array.isArray(vuln.severity)) {
    for (const s of vuln.severity) {
      if (s.score && typeof s.score === 'string') {
        const numScore = cvssBaseScore(s.score)
        if (!isNaN(numScore)) {
          if (numScore >= 9.0) return 'critical'
          if (numScore >= 7.0) return 'high'
          if (numScore >= 4.0) return 'moderate'
          return 'low'
        }
      }
    }
  }

  return 'moderate'
}

/**
 * Finds the lowest fixed version above the installed version for an advisory.
 * If no fix is above installedVersion, returns null (meaning report-only).
 */
export function resolveLowestFixedVersion(
  vuln: OsvVulnerability,
  packageName: string,
  installedVersion: string,
): string | null {
  const fixedVersions: string[] = []

  for (const aff of vuln.affected ?? []) {
    if (aff.package?.name && aff.package.name !== packageName) continue
    for (const range of aff.ranges ?? []) {
      if (range.type === 'SEMVER' || range.type === 'ECOSYSTEM') {
        for (const ev of range.events ?? []) {
          if (ev.fixed) {
            fixedVersions.push(ev.fixed)
          }
        }
      }
    }
  }

  const validFixes = fixedVersions.flatMap((fix) => {
    const canonical = canonicalPackageVersion(fix)
    if (canonical === null || compareSemver(canonical, installedVersion) <= 0) return []
    return [canonical]
  })
  if (validFixes.length === 0) return null

  validFixes.sort(compareSemver)
  return validFixes[0] ?? null
}

const OSV_API_URL = 'https://api.osv.dev/v1/querybatch'

/** CVSS v3 metric weights. A vector with no numeric score still has a base score. */
const CVSS_AV: Readonly<Record<string, number>> = { N: 0.85, A: 0.62, L: 0.55, P: 0.2 }
const CVSS_AC: Readonly<Record<string, number>> = { L: 0.77, H: 0.44 }
const CVSS_UI: Readonly<Record<string, number>> = { N: 0.85, R: 0.62 }
const CVSS_CIA: Readonly<Record<string, number>> = { H: 0.56, L: 0.22, N: 0 }

function cvssMetric(vector: string, name: string): string | null {
  const match = new RegExp(`(?:^|/)${name}:([^/]+)`).exec(vector)
  return match?.[1] ?? null
}

function cvssRoundup(value: number): number {
  return Math.ceil(value * 10 - 1e-9) / 10
}

/** A bare number, or the CVSS v3.1 base score of a vector. Null when neither can be read. */
function cvssBaseScore(score: string): number {
  const numeric = Number(score)
  if (Number.isFinite(numeric) && numeric >= 0 && numeric <= 10 && !score.startsWith('CVSS:')) {
    return numeric
  }
  if (!score.startsWith('CVSS:3.')) return Number.NaN
  const av = CVSS_AV[cvssMetric(score, 'AV') ?? '']
  const ac = CVSS_AC[cvssMetric(score, 'AC') ?? '']
  const ui = CVSS_UI[cvssMetric(score, 'UI') ?? '']
  const c = CVSS_CIA[cvssMetric(score, 'C') ?? '']
  const i = CVSS_CIA[cvssMetric(score, 'I') ?? '']
  const a = CVSS_CIA[cvssMetric(score, 'A') ?? '']
  const scope = cvssMetric(score, 'S')
  const prKey = cvssMetric(score, 'PR')
  const pr =
    prKey === 'N'
      ? 0.85
      : prKey === 'L'
        ? scope === 'C'
          ? 0.68
          : 0.62
        : prKey === 'H'
          ? scope === 'C'
            ? 0.5
            : 0.27
          : undefined
  if (
    av === undefined ||
    ac === undefined ||
    ui === undefined ||
    pr === undefined ||
    c === undefined ||
    i === undefined ||
    a === undefined ||
    (scope !== 'U' && scope !== 'C')
  ) {
    return Number.NaN
  }
  const iss = 1 - (1 - c) * (1 - i) * (1 - a)
  const impact = scope === 'U' ? 6.42 * iss : 7.52 * (iss - 0.029) - 3.25 * (iss - 0.02) ** 15
  if (impact <= 0) return 0
  const exploitability = 8.22 * av * ac * pr * ui
  const raw = scope === 'U' ? impact + exploitability : 1.08 * (impact + exploitability)
  return cvssRoundup(Math.min(raw, 10))
}

function advisoryIsStub(vuln: OsvVulnerability): boolean {
  return (
    vuln.summary === undefined &&
    vuln.details === undefined &&
    vuln.affected === undefined &&
    vuln.severity === undefined &&
    vuln.database_specific === undefined
  )
}
const CACHE_TTL_MS = 24 * 60 * 60 * 1000 // 24 hours
const BATCH_SIZE = 1000
const MAX_RESPONSE_BYTES = 32 * 1024 * 1024

export interface OsvCacheEntry {
  timestamp: number
  vulns: OsvVulnerability[]
}

export interface OsvLookupOptions {
  fetchImpl?: typeof fetch
  apiUrl?: string
  cache?: Map<string, OsvCacheEntry>
  now?: number
}

const sharedCache = new Map<string, OsvCacheEntry>()

async function collectAdvisory(
  doFetch: typeof fetch,
  apiUrl: string,
  cache: Map<string, OsvCacheEntry>,
  now: number,
  pkg: { name: string; version: string },
  first: OsvBatchResult | undefined,
): Promise<OsvVulnerability[]> {
  const collected = [...(first?.vulns ?? [])]
  let token = first?.next_page_token
  let bytes = 0
  const queryUrl = apiUrl.replace(/\/querybatch\/?$/, '/query')
  while (token && bytes < MAX_RESPONSE_BYTES) {
    const response = await doFetch(queryUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        package: { name: pkg.name, ecosystem: 'npm' },
        version: pkg.version,
        page_token: token,
      }),
      signal: AbortSignal.timeout(30_000),
    })
    if (!response.ok) break
    const text = await response.text()
    bytes += text.length
    if (bytes > MAX_RESPONSE_BYTES) break
    const page = JSON.parse(text) as OsvBatchResult
    collected.push(...(page.vulns ?? []))
    token = page.next_page_token
  }

  const vulnUrl = apiUrl.replace(/\/querybatch\/?$/, '/vulns')
  const hydrated = await mapLimit(collected, ADVISORY_CONCURRENCY, async (vuln) => {
    if (!advisoryIsStub(vuln) || !vuln.id) return vuln
    const cacheKey = `id:${vuln.id}@${vuln.modified ?? ''}`
    const cached = cache.get(cacheKey)
    const cachedVuln = cached?.vulns[0]
    if (
      cached &&
      cachedVuln &&
      now - cached.timestamp < CACHE_TTL_MS &&
      !advisoryIsStub(cachedVuln)
    ) {
      return cachedVuln
    }
    const response = await doFetch(`${vulnUrl}/${encodeURIComponent(vuln.id)}`, {
      signal: AbortSignal.timeout(30_000),
    })
    if (!response.ok) return null
    const text = await response.text()
    if (text.length > MAX_RESPONSE_BYTES) return null
    const advisory = JSON.parse(text) as OsvVulnerability
    cache.set(cacheKey, { timestamp: now, vulns: [advisory] })
    return advisory
  })
  return hydrated.filter((vuln): vuln is OsvVulnerability => vuln !== null)
}

/**
 * Batch queries OSV.dev for vulnerabilities in the given packages.
 * Caches results for 24 hours. If OSV is down or unreachable, returns { status: 'incomplete' }.
 */
export async function queryOsv(
  packages: readonly LockedPackage[],
  options: OsvLookupOptions = {},
): Promise<OsvQueryResult> {
  const doFetch = options.fetchImpl ?? fetch
  const apiUrl = options.apiUrl ?? OSV_API_URL
  const cache = options.cache ?? sharedCache
  const now = options.now ?? Date.now()

  const uniquePkgs = new Map<string, { name: string; version: string }>()
  for (const pkg of packages) {
    if (pkg.name && pkg.version) {
      uniquePkgs.set(`${pkg.name}@${pkg.version}`, { name: pkg.name, version: pkg.version })
    }
  }

  const uncachedQueries: Array<{ name: string; version: string }> = []
  const vulnsByPkg = new Map<string, OsvVulnerability[]>()

  for (const [key, pkg] of uniquePkgs) {
    const cached = cache.get(key)
    if (cached && now - cached.timestamp < CACHE_TTL_MS) {
      vulnsByPkg.set(key, cached.vulns)
    } else {
      uncachedQueries.push(pkg)
    }
  }

  if (uncachedQueries.length > 0) {
    for (let i = 0; i < uncachedQueries.length; i += BATCH_SIZE) {
      const slice = uncachedQueries.slice(i, i + BATCH_SIZE)
      const requestPayload = {
        queries: slice.map((p) => ({
          package: { name: p.name, ecosystem: 'npm' },
          version: p.version,
        })),
      }

      try {
        const response = await doFetch(apiUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(requestPayload),
          signal: AbortSignal.timeout(30_000),
        })

        if (!response.ok) {
          return {
            status: 'incomplete',
            findings: [],
            error: `OSV query failed with HTTP ${response.status}`,
          }
        }

        const declared = Number(response.headers.get('content-length') ?? 0)
        if (declared > MAX_RESPONSE_BYTES) {
          return { status: 'incomplete', findings: [], error: 'OSV response too large' }
        }
        const text = await response.text()
        if (text.length > MAX_RESPONSE_BYTES) {
          return { status: 'incomplete', findings: [], error: 'OSV response too large' }
        }
        const data = JSON.parse(text) as OsvBatchResponse
        const results = data.results ?? []
        const hydrated = await mapLimit(slice, ADVISORY_CONCURRENCY, async (queryPkg, j) => ({
          key: `${queryPkg.name}@${queryPkg.version}`,
          vulns: await collectAdvisory(doFetch, apiUrl, cache, now, queryPkg, results[j]),
        }))
        for (const row of hydrated) {
          cache.set(row.key, { timestamp: now, vulns: row.vulns })
          vulnsByPkg.set(row.key, row.vulns)
        }
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        return {
          status: 'incomplete',
          findings: [],
          error: `OSV query failed: ${reason}`,
        }
      }
    }
  }

  const findings: OsvFinding[] = []

  for (const [key, vulns] of vulnsByPkg) {
    const atIndex = key.lastIndexOf('@')
    const pkgName = key.slice(0, atIndex)
    const pkgVersion = key.slice(atIndex + 1)

    for (const vuln of vulns) {
      const severity = parseSeverity(vuln)
      const fixedVersion = resolveLowestFixedVersion(vuln, pkgName, pkgVersion)
      const cveAliases = (vuln.aliases ?? []).filter((a) => a.startsWith('CVE-'))

      findings.push({
        advisoryId: vuln.id,
        cveAliases,
        packageName: pkgName,
        installedVersion: pkgVersion,
        severity,
        summary: vuln.summary ?? vuln.details ?? 'Security vulnerability',
        fixedVersion,
      })
    }
  }

  return {
    status: 'complete',
    findings,
  }
}
