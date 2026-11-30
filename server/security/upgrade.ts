import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { parsePackageLock, parsePnpmLock } from './lockfiles.ts'
import { compareSemver } from './osv.ts'

export interface UpgradeOptions {
  readonly workspacePath: string
  readonly packageName: string
  readonly targetVersion: string
  readonly runCommand?: (
    command: string,
    cwd: string,
  ) => Promise<{ stdout: string; stderr: string }>
}

const PACKAGE_NAME = /^(?:@[a-z0-9~][a-z0-9._~-]*\/)?[a-z0-9~][a-z0-9._~-]*$/
const PACKAGE_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/

export interface UpgradeResult {
  readonly packageManager: 'npm' | 'pnpm'
  readonly diff: string
}

/**
 * Creates a standard unified diff string for a file change.
 */
export function createUnifiedDiff(
  filePath: string,
  oldContent: string,
  newContent: string,
): string {
  const normalizedOld = oldContent.replace(/\r\n/g, '\n')
  const normalizedNew = newContent.replace(/\r\n/g, '\n')

  if (normalizedOld === normalizedNew) {
    return ''
  }

  const oldLines = normalizedOld.split('\n')
  const newLines = normalizedNew.split('\n')

  let start = 0
  while (
    start < oldLines.length &&
    start < newLines.length &&
    oldLines[start] === newLines[start]
  ) {
    start++
  }

  let oldEnd = oldLines.length - 1
  let newEnd = newLines.length - 1
  while (oldEnd >= start && newEnd >= start && oldLines[oldEnd] === newLines[newEnd]) {
    oldEnd--
    newEnd--
  }

  const contextBefore = Math.max(0, start - 3)
  const contextAfterOld = Math.min(oldLines.length, oldEnd + 4)
  const contextAfterNew = Math.min(newLines.length, newEnd + 4)

  const hunkOldCount = contextAfterOld - contextBefore
  const hunkNewCount = contextAfterNew - contextBefore

  const hunkLines: string[] = []
  for (let i = contextBefore; i < start; i++) {
    hunkLines.push(` ${oldLines[i] ?? ''}`)
  }
  for (let i = start; i <= oldEnd; i++) {
    hunkLines.push(`-${oldLines[i] ?? ''}`)
  }
  for (let i = start; i <= newEnd; i++) {
    hunkLines.push(`+${newLines[i] ?? ''}`)
  }
  for (let i = oldEnd + 1; i < contextAfterOld; i++) {
    hunkLines.push(` ${oldLines[i] ?? ''}`)
  }

  return [
    `diff --git a/${filePath} b/${filePath}`,
    `--- a/${filePath}`,
    `+++ b/${filePath}`,
    `@@ -${contextBefore + 1},${hunkOldCount} +${contextBefore + 1},${hunkNewCount} @@`,
    ...hunkLines,
    '',
  ].join('\n')
}

/**
 * Checks if a workspace still has a vulnerable package in its lockfile.
 * Returns true if the vulnerable package is still installed at <= vulnerableVersion.
 */
export async function isVulnerablePackageInWorkspace(
  workspacePath: string,
  packageName: string,
  vulnerableVersion: string,
): Promise<boolean> {
  const pnpmPath = path.join(workspacePath, 'pnpm-lock.yaml')
  const pnpmContent = await fs.readFile(pnpmPath, 'utf8').catch(() => null)
  if (pnpmContent !== null) {
    const parsed = parsePnpmLock(pnpmContent)
    const found = parsed.packages.find((p) => p.name === packageName)
    if (!found) return true
    return compareSemver(found.version, vulnerableVersion) <= 0
  }

  const npmPath = path.join(workspacePath, 'package-lock.json')
  const npmContent = await fs.readFile(npmPath, 'utf8').catch(() => null)
  if (npmContent !== null) {
    const parsed = parsePackageLock(npmContent)
    const found = parsed.packages.find((p) => p.name === packageName)
    if (!found) return true
    return compareSemver(found.version, vulnerableVersion) <= 0
  }

  // No lockfile, or the package is gone: the vulnerable install is not shown to be removed.
  return true
}

/**
 * Updates a package-lock.json content string in-memory with the new package version.
 */
export function updatePackageLockJson(
  content: string,
  packageName: string,
  targetVersion: string,
): string {
  try {
    const parsed = JSON.parse(content) as Record<string, unknown>
    const packages = parsed.packages as
      Record<string, { version?: string; dependencies?: Record<string, string> }> | undefined
    if (packages) {
      const nodeModulesKey = `node_modules/${packageName}`
      if (packages[nodeModulesKey]) {
        packages[nodeModulesKey] = {
          ...packages[nodeModulesKey],
          version: targetVersion,
        }
      }
      const rootPkg = packages['']
      if (rootPkg?.dependencies && packageName in rootPkg.dependencies) {
        rootPkg.dependencies[packageName] = targetVersion
      }
    }

    const dependencies = parsed.dependencies as Record<string, { version?: string }> | undefined
    if (dependencies && dependencies[packageName]) {
      dependencies[packageName] = {
        ...dependencies[packageName],
        version: targetVersion,
      }
    }

    return `${JSON.stringify(parsed, null, 2)}\n`
  } catch {
    return content
  }
}

/**
 * Runs the package upgrade in the given workspace, returning the package manager used and git diff.
 */
export async function upgradeDependency(options: UpgradeOptions): Promise<UpgradeResult> {
  const { workspacePath, packageName, targetVersion, runCommand } = options

  // Both values come from lockfiles and advisories and are interpolated into a shell command.
  if (!PACKAGE_NAME.test(packageName) || packageName.length > 214) {
    throw new Error(`Refusing to upgrade invalid package name: ${JSON.stringify(packageName)}`)
  }
  if (!PACKAGE_VERSION.test(targetVersion) || targetVersion.length > 128) {
    throw new Error(`Refusing to upgrade to invalid version: ${JSON.stringify(targetVersion)}`)
  }

  const pnpmPath = path.join(workspacePath, 'pnpm-lock.yaml')
  const hasPnpm = await fs
    .access(pnpmPath)
    .then(() => true)
    .catch(() => false)

  if (hasPnpm) {
    const oldPnpm = await fs.readFile(pnpmPath, 'utf8')
    if (runCommand) {
      await runCommand(`pnpm add ${packageName}@${targetVersion} --ignore-scripts`, workspacePath)
      const newPnpm = await fs.readFile(pnpmPath, 'utf8')
      const diff = createUnifiedDiff('pnpm-lock.yaml', oldPnpm, newPnpm)
      return { packageManager: 'pnpm', diff }
    }
    // Direct replacement for offline/testing
    const escapedPkg = packageName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const regex = new RegExp(`(/${escapedPkg}@)[^:\\s]+`, 'g')
    const newPnpm = oldPnpm.replace(regex, `$1${targetVersion}`)
    const diff = createUnifiedDiff('pnpm-lock.yaml', oldPnpm, newPnpm)
    await fs.writeFile(pnpmPath, newPnpm, 'utf8')
    return { packageManager: 'pnpm', diff }
  }

  const npmPath = path.join(workspacePath, 'package-lock.json')
  const hasNpm = await fs
    .access(npmPath)
    .then(() => true)
    .catch(() => false)

  if (hasNpm) {
    const oldNpm = await fs.readFile(npmPath, 'utf8')
    if (runCommand) {
      await runCommand(
        `npm install ${packageName}@${targetVersion} --package-lock-only --ignore-scripts`,
        workspacePath,
      )
      const newNpm = await fs.readFile(npmPath, 'utf8')
      const diff = createUnifiedDiff('package-lock.json', oldNpm, newNpm)
      return { packageManager: 'npm', diff }
    }
    const newNpm = updatePackageLockJson(oldNpm, packageName, targetVersion)
    const diff = createUnifiedDiff('package-lock.json', oldNpm, newNpm)
    await fs.writeFile(npmPath, newNpm, 'utf8')
    return { packageManager: 'npm', diff }
  }

  throw new Error('No supported lockfile (pnpm-lock.yaml or package-lock.json) found')
}
