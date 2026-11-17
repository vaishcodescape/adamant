import { type LockedPackage } from './lockfiles.ts'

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
}

export function parseSemver(v: string): Semver | null {
  const clean = v.trim().replace(/^[v^~>=<]+/, '')
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(clean)
  if (!match) return null
  return {
    major: parseInt(match[1] ?? '0', 10),
    minor: parseInt(match[2] ?? '0', 10),
    patch: parseInt(match[3] ?? '0', 10),
    prerelease: match[4],
  }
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
  if (a.prerelease && b.prerelease) return a.prerelease.localeCompare(b.prerelease)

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
        const cvssMatch = /CVSS:[^/]+\/(?:AV:[^/]+\/)*S:[^/]+\/([0-9.]+)/.exec(s.score)
        const numScore = cvssMatch ? parseFloat(cvssMatch[1] ?? '') : parseFloat(s.score)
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

  const validFixes = fixedVersions.filter(
    (fix) => parseSemver(fix) !== null && compareSemver(fix, installedVersion) > 0,
  )
  if (validFixes.length === 0) return null

  validFixes.sort(compareSemver)
  return validFixes[0] ?? null
}

const OSV_API_URL = 'https://api.osv.dev/v1/querybatch'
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

        for (let j = 0; j < slice.length; j++) {
          const queryPkg = slice[j]
          if (!queryPkg) continue
          const key = `${queryPkg.name}@${queryPkg.version}`
          const vulns = results[j]?.vulns ?? []
          cache.set(key, { timestamp: now, vulns })
          vulnsByPkg.set(key, vulns)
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
