import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

// Resolves workspace test tool packages relative to tests/package.json so commands
// work identically under both hoisted root node_modules and nested workspace node_modules.
const requireFromTests = createRequire(resolve(process.cwd(), 'tests/package.json'))

const args = process.argv.slice(2)
const nodeArgs = []
while (args[0]?.startsWith('--import=')) {
  const pkg = args.shift().slice('--import='.length)
  nodeArgs.push('--import', pathToFileURL(requireFromTests.resolve(pkg)).href)
}

const pkgName = args.shift()
if (!pkgName) {
  console.error('Usage: node scripts/run-test-bin.mjs [--import=<pkg>] <package> [...args]')
  process.exit(1)
}

const pkgJsonPath = requireFromTests.resolve(`${pkgName}/package.json`)
const pkg = JSON.parse(readFileSync(pkgJsonPath, 'utf8'))
const binRel = typeof pkg.bin === 'string' ? pkg.bin : Object.values(pkg.bin ?? {})[0]
if (!binRel) {
  console.error(`Package "${pkgName}" does not declare a bin entry`)
  process.exit(1)
}

const binPath = resolve(dirname(pkgJsonPath), binRel)
const result = spawnSync(process.execPath, [...nodeArgs, binPath, ...args], { stdio: 'inherit' })
if (result.error) throw result.error
process.exit(result.status ?? 1)
