import { parse as parseYaml } from 'yaml'

export interface LockedPackage {
  /** Package name, e.g. "lodash" or "@babel/core". */
  readonly name: string
  /** Resolved installed version, e.g. "4.17.21". */
  readonly version: string
  /** True if declared as a direct dependency in package.json/importer; false if transitive. */
  readonly direct: boolean
  /** "prod" for production dependencies, "dev" for development-only dependencies. */
  readonly scope: 'prod' | 'dev'
}

export interface LockfileManifest {
  readonly format: 'npm' | 'pnpm'
  readonly lockfileVersion: string | number
  readonly packages: readonly LockedPackage[]
}

interface NpmPackageEntry {
  name?: string
  version?: string
  dev?: boolean
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
}

interface NpmLegacyDepEntry {
  version: string
  dev?: boolean
  dependencies?: Record<string, NpmLegacyDepEntry>
}

/**
 * Parses an npm package-lock.json (supporting lockfileVersion 2 and 3, plus legacy v1/v2 dependencies tree).
 */
export function parsePackageLock(content: string): LockfileManifest {
  const json = JSON.parse(content)
  const lockfileVersion = json.lockfileVersion ?? 1
  const packagesMap = new Map<
    string,
    { name: string; version: string; direct: boolean; scope: 'prod' | 'dev' }
  >()

  function record(name: string, version: string, direct: boolean, scope: 'prod' | 'dev') {
    if (!name || !version) return
    const key = `${name}@${version}`
    const existing = packagesMap.get(key)
    if (!existing) {
      packagesMap.set(key, { name, version, direct, scope })
    } else {
      packagesMap.set(key, {
        name,
        version,
        direct: existing.direct || direct,
        scope: existing.scope === 'prod' || scope === 'prod' ? 'prod' : 'dev',
      })
    }
  }

  if (json.packages && typeof json.packages === 'object') {
    const root = (json.packages[''] ?? {}) as NpmPackageEntry
    const directProdNames = new Set<string>([
      ...Object.keys(root.dependencies ?? {}),
      ...Object.keys(root.peerDependencies ?? {}),
      ...Object.keys(root.optionalDependencies ?? {}),
    ])
    const directDevNames = new Set<string>(Object.keys(root.devDependencies ?? {}))

    for (const [pkgPath, entryRaw] of Object.entries(json.packages)) {
      if (pkgPath === '') continue
      const entry = (entryRaw ?? {}) as NpmPackageEntry
      const version = entry.version
      if (!version) continue

      let name = entry.name
      if (!name) {
        // e.g. "node_modules/lodash" or "node_modules/@babel/core" or "node_modules/a/node_modules/b"
        const segments = pkgPath.split('node_modules/')
        name = segments[segments.length - 1] ?? ''
      }
      if (!name) continue

      // Direct if it is top-level (only one "node_modules/") and declared in root deps
      const isTopLevel = !pkgPath.slice('node_modules/'.length).includes('node_modules/')
      const isDeclared = directProdNames.has(name) || directDevNames.has(name)
      const direct = isTopLevel && isDeclared

      let scope: 'prod' | 'dev' = 'prod'
      if (entry.dev === true || (!directProdNames.has(name) && directDevNames.has(name))) {
        scope = 'dev'
      }

      record(name, version, direct, scope)
    }
  } else if (json.dependencies && typeof json.dependencies === 'object') {
    function walkLegacy(deps: Record<string, NpmLegacyDepEntry>, isDirect: boolean) {
      for (const [name, entry] of Object.entries(deps)) {
        if (!entry || !entry.version) continue
        const scope = entry.dev ? 'dev' : 'prod'
        record(name, entry.version, isDirect, scope)
        if (entry.dependencies) {
          walkLegacy(entry.dependencies, false)
        }
      }
    }
    walkLegacy(json.dependencies, true)
  }

  const sorted = [...packagesMap.values()].sort(
    (a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version),
  )

  return {
    format: 'npm',
    lockfileVersion,
    packages: sorted,
  }
}

/**
 * Extracts the package name and version from a pnpm package key.
 * Handles patterns such as:
 * - "/lodash@4.17.21"
 * - "lodash@4.17.21"
 * - "/@babel/core@7.24.0"
 * - "@babel/core@7.24.0"
 * - "foo@1.0.0(react@18.2.0)"
 * - "foo@1.0.0_bar@2.0.0"
 */
export function parsePnpmPackageKey(key: string): { name: string; version: string } | null {
  let raw = key.trim()
  if (raw.startsWith('/')) raw = raw.slice(1)
  if (raw.startsWith("'") && raw.endsWith("'")) raw = raw.slice(1, -1)

  // Strip peer dependency parameters e.g. (react@18.2.0)
  const paren = raw.indexOf('(')
  if (paren !== -1) {
    raw = raw.slice(0, paren)
  }

  // Strip underscore metadata e.g. _esbuild@0.18.2
  const underscore = raw.indexOf('_')
  if (underscore !== -1) {
    raw = raw.slice(0, underscore)
  }

  const atIndex = raw.lastIndexOf('@')
  if (atIndex <= 0) return null

  const name = raw.slice(0, atIndex)
  const version = raw.slice(atIndex + 1)
  if (!name || !version) return null

  return { name, version }
}

/**
 * Parses a pnpm pnpm-lock.yaml (supporting lockfileVersion 6.x and 9.x, including workspaces).
 */
export function parsePnpmLock(content: string): LockfileManifest {
  const yaml = parseYaml(content)
  if (!yaml || typeof yaml !== 'object') {
    return { format: 'pnpm', lockfileVersion: 'unknown', packages: [] }
  }

  const lockfileVersion = yaml.lockfileVersion ?? 'unknown'
  const packagesMap = new Map<
    string,
    { name: string; version: string; direct: boolean; scope: 'prod' | 'dev' }
  >()

  function record(name: string, version: string, direct: boolean, scope: 'prod' | 'dev') {
    if (!name || !version) return
    const key = `${name}@${version}`
    const existing = packagesMap.get(key)
    if (!existing) {
      packagesMap.set(key, { name, version, direct, scope })
    } else {
      packagesMap.set(key, {
        name,
        version,
        direct: existing.direct || direct,
        scope: existing.scope === 'prod' || scope === 'prod' ? 'prod' : 'dev',
      })
    }
  }

  const directProd = new Map<string, string>()
  const directDev = new Map<string, string>()

  function extractDirectDeps(deps: unknown, target: Map<string, string>) {
    if (!deps || typeof deps !== 'object') return
    for (const [name, val] of Object.entries(deps)) {
      if (typeof val === 'string') {
        if (!val.startsWith('workspace:') && !val.startsWith('link:')) {
          target.set(name, val)
        }
      } else if (val && typeof val === 'object') {
        const entry = val as { version?: string; specifier?: string }
        const v = entry.version ?? entry.specifier
        if (v && !v.startsWith('workspace:') && !v.startsWith('link:')) {
          const cleanVersion = v.split('(')[0]?.split('_')[0] ?? v
          target.set(name, cleanVersion)
        }
      }
    }
  }

  if (yaml.importers && typeof yaml.importers === 'object') {
    for (const importer of Object.values(yaml.importers)) {
      if (importer && typeof importer === 'object') {
        const imp = importer as { dependencies?: unknown; devDependencies?: unknown }
        extractDirectDeps(imp.dependencies, directProd)
        extractDirectDeps(imp.devDependencies, directDev)
      }
    }
  } else {
    extractDirectDeps(yaml.dependencies, directProd)
    extractDirectDeps(yaml.devDependencies, directDev)
  }

  if (yaml.packages && typeof yaml.packages === 'object') {
    for (const [pkgKey, entryRaw] of Object.entries(yaml.packages)) {
      const parsed = parsePnpmPackageKey(pkgKey)
      if (!parsed) continue
      const { name, version } = parsed

      const entry = (entryRaw ?? {}) as { dev?: boolean }
      const isDirectProd = directProd.has(name)
      const isDirectDev = directDev.has(name)
      const direct = isDirectProd || isDirectDev

      let scope: 'prod' | 'dev' = 'prod'
      if (isDirectProd) {
        scope = 'prod'
      } else if (isDirectDev) {
        scope = 'dev'
      } else if (entry.dev === true) {
        scope = 'dev'
      }

      record(name, version, direct, scope)
    }
  }

  for (const [name, version] of directProd) {
    record(name, version, true, 'prod')
  }
  for (const [name, version] of directDev) {
    if (!directProd.has(name)) {
      record(name, version, true, 'dev')
    }
  }

  const sorted = [...packagesMap.values()].sort(
    (a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version),
  )

  return {
    format: 'pnpm',
    lockfileVersion,
    packages: sorted,
  }
}

/**
 * Reads and parses the repository lockfile via the provided file getter (e.g. GitHub Contents API).
 * Checks pnpm-lock.yaml first, then package-lock.json. Returns null if neither exists.
 * Both reads start together, but a failed package-lock.json read must not hide a pnpm lockfile.
 */
export async function readRepoLockfile(
  getFile: (path: string) => Promise<string | null>,
): Promise<LockfileManifest | null> {
  const read = (path: string) =>
    getFile(path).then(
      (text) => ({ ok: true as const, text }),
      (error: unknown) => ({ ok: false as const, error }),
    )
  const pnpmRead = read('pnpm-lock.yaml')
  const npmRead = read('package-lock.json')
  const pnpm = await pnpmRead
  if (!pnpm.ok) throw pnpm.error
  if (pnpm.text !== null) return parsePnpmLock(pnpm.text)
  const npm = await npmRead
  if (!npm.ok) throw npm.error
  if (npm.text !== null) return parsePackageLock(npm.text)
  return null
}
