import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  parsePackageLock,
  parsePnpmLock,
  parsePnpmPackageKey,
  readRepoLockfile,
} from '../../server/security/lockfiles.ts'

const __dirname = dirname(fileURLToPath(import.meta.url))
const fixture = (name: string) => readFileSync(join(__dirname, 'fixtures', name), 'utf8')

describe('Lockfile reader: npm package-lock.json', () => {
  it('parses npm lockfile v2 with direct/transitive and prod/dev dependencies', () => {
    const content = fixture('package-lock-v2.json')
    const manifest = parsePackageLock(content)

    assert.equal(manifest.format, 'npm')
    assert.equal(manifest.lockfileVersion, 2)

    const express = manifest.packages.find((p) => p.name === 'express')
    assert.deepEqual(express, {
      name: 'express',
      version: '4.18.2',
      direct: true,
      scope: 'prod',
    })

    const ts = manifest.packages.find((p) => p.name === 'typescript')
    assert.deepEqual(ts, {
      name: 'typescript',
      version: '5.2.2',
      direct: true,
      scope: 'dev',
    })

    const nodeTypes = manifest.packages.find((p) => p.name === '@types/node')
    assert.deepEqual(nodeTypes, {
      name: '@types/node',
      version: '20.10.0',
      direct: true,
      scope: 'dev',
    })

    const ms = manifest.packages.find((p) => p.name === 'ms')
    assert.deepEqual(ms, {
      name: 'ms',
      version: '2.1.3',
      direct: false,
      scope: 'prod',
    })

    const tslib = manifest.packages.find((p) => p.name === 'tslib')
    assert.deepEqual(tslib, {
      name: 'tslib',
      version: '2.6.2',
      direct: false,
      scope: 'dev',
    })
  })

  it('parses npm lockfile v3 with scoped and nested dependencies', () => {
    const content = fixture('package-lock-v3.json')
    const manifest = parsePackageLock(content)

    assert.equal(manifest.format, 'npm')
    assert.equal(manifest.lockfileVersion, 3)

    const hono = manifest.packages.find((p) => p.name === 'hono')
    assert.deepEqual(hono, {
      name: 'hono',
      version: '4.0.0',
      direct: true,
      scope: 'prod',
    })

    const vitest = manifest.packages.find((p) => p.name === 'vitest')
    assert.deepEqual(vitest, {
      name: 'vitest',
      version: '1.0.0',
      direct: true,
      scope: 'dev',
    })

    const negotiator = manifest.packages.find((p) => p.name === 'negotiator')
    assert.deepEqual(negotiator, {
      name: 'negotiator',
      version: '0.6.3',
      direct: false,
      scope: 'prod',
    })

    const bar = manifest.packages.find((p) => p.name === 'bar')
    assert.deepEqual(bar, {
      name: 'bar',
      version: '1.2.0',
      direct: false,
      scope: 'prod',
    })
  })
})

describe('Lockfile reader: pnpm pnpm-lock.yaml', () => {
  it('parses pnpm package keys accurately', () => {
    assert.deepEqual(parsePnpmPackageKey('/lodash@4.17.21'), {
      name: 'lodash',
      version: '4.17.21',
    })
    assert.deepEqual(parsePnpmPackageKey('@babel/core@7.24.0'), {
      name: '@babel/core',
      version: '7.24.0',
    })
    assert.deepEqual(parsePnpmPackageKey('/@dnd-kit/core@6.3.1(react@18.2.0)'), {
      name: '@dnd-kit/core',
      version: '6.3.1',
    })
    assert.deepEqual(parsePnpmPackageKey('foo@1.0.0_esbuild@0.18.2'), {
      name: 'foo',
      version: '1.0.0',
    })
  })

  it('parses pnpm lockfile v6 with single-project dependencies', () => {
    const content = fixture('pnpm-lock-v6.yaml')
    const manifest = parsePnpmLock(content)

    assert.equal(manifest.format, 'pnpm')
    assert.equal(manifest.lockfileVersion, '6.0')

    const lodash = manifest.packages.find((p) => p.name === 'lodash')
    assert.deepEqual(lodash, {
      name: 'lodash',
      version: '4.17.21',
      direct: true,
      scope: 'prod',
    })

    const ts = manifest.packages.find((p) => p.name === 'typescript')
    assert.deepEqual(ts, {
      name: 'typescript',
      version: '5.0.4',
      direct: true,
      scope: 'dev',
    })

    const ms = manifest.packages.find((p) => p.name === 'ms')
    assert.deepEqual(ms, {
      name: 'ms',
      version: '2.1.3',
      direct: false,
      scope: 'prod',
    })
  })

  it('parses pnpm lockfile v9 with importers and peer dependencies', () => {
    const content = fixture('pnpm-lock-v9.yaml')
    const manifest = parsePnpmLock(content)

    assert.equal(manifest.format, 'pnpm')
    assert.equal(manifest.lockfileVersion, '9.0')

    const hono = manifest.packages.find((p) => p.name === 'hono')
    assert.deepEqual(hono, {
      name: 'hono',
      version: '4.0.0',
      direct: true,
      scope: 'prod',
    })

    const ts = manifest.packages.find((p) => p.name === 'typescript')
    assert.deepEqual(ts, {
      name: 'typescript',
      version: '5.4.0',
      direct: true,
      scope: 'dev',
    })

    const babel = manifest.packages.find((p) => p.name === '@babel/core')
    assert.deepEqual(babel, {
      name: '@babel/core',
      version: '7.24.0',
      direct: false,
      scope: 'dev',
    })

    const dnd = manifest.packages.find((p) => p.name === '@dnd-kit/core')
    assert.deepEqual(dnd, {
      name: '@dnd-kit/core',
      version: '6.3.1',
      direct: false,
      scope: 'prod',
    })

    const negotiator = manifest.packages.find((p) => p.name === 'negotiator')
    assert.deepEqual(negotiator, {
      name: 'negotiator',
      version: '0.6.3',
      direct: false,
      scope: 'prod',
    })
  })

  it('parses pnpm lockfile with multiple workspace packages and filters workspace links', () => {
    const content = fixture('pnpm-lock-workspace.yaml')
    const manifest = parsePnpmLock(content)

    assert.equal(manifest.format, 'pnpm')

    const prettier = manifest.packages.find((p) => p.name === 'prettier')
    assert.deepEqual(prettier, {
      name: 'prettier',
      version: '3.0.0',
      direct: true,
      scope: 'dev',
    })

    const lodash = manifest.packages.find((p) => p.name === 'lodash')
    assert.deepEqual(lodash, {
      name: 'lodash',
      version: '4.17.21',
      direct: true,
      scope: 'prod',
    })

    const jest = manifest.packages.find((p) => p.name === 'jest')
    assert.deepEqual(jest, {
      name: 'jest',
      version: '29.0.0',
      direct: true,
      scope: 'dev',
    })

    const chalk = manifest.packages.find((p) => p.name === 'chalk')
    assert.deepEqual(chalk, {
      name: 'chalk',
      version: '4.1.2',
      direct: false,
      scope: 'prod',
    })

    assert.equal(
      manifest.packages.some((p) => p.name.includes('@adamant/pkg-a')),
      false,
    )
  })
})

describe('readRepoLockfile', () => {
  it('reads pnpm-lock.yaml when present', async () => {
    const files: Record<string, string> = {
      'pnpm-lock.yaml': fixture('pnpm-lock-v9.yaml'),
      'package-lock.json': fixture('package-lock-v3.json'),
    }
    const manifest = await readRepoLockfile(async (path) => files[path] ?? null)
    assert.equal(manifest?.format, 'pnpm')
  })

  it('keeps pnpm-lock.yaml when package-lock.json cannot be read', async () => {
    const manifest = await readRepoLockfile(async (path) => {
      if (path === 'package-lock.json') throw new Error('GitHub GET package-lock.json failed: 500')
      if (path === 'pnpm-lock.yaml') return fixture('pnpm-lock-v9.yaml')
      return null
    })
    assert.equal(manifest?.format, 'pnpm')
  })

  it('falls back to package-lock.json when pnpm-lock.yaml is absent', async () => {
    const files: Record<string, string> = {
      'package-lock.json': fixture('package-lock-v3.json'),
    }
    const manifest = await readRepoLockfile(async (path) => files[path] ?? null)
    assert.equal(manifest?.format, 'npm')
  })

  it('returns null when no lockfile is found', async () => {
    const manifest = await readRepoLockfile(async () => null)
    assert.equal(manifest, null)
  })
})
