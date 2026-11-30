import { execFileSync } from 'node:child_process'
import * as fsSync from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import * as http from 'node:http'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { type OracleResult } from '@adamant/contract'
import { compileHealGraph } from '../agent/graph.ts'
import { createMemoryRecorder } from '../agent/recorder.ts'
import { validateBoundedPatch } from './bounded-patch-policy.ts'
import { scanSourceCode } from './code-scan.ts'
import {
  DEV_INPUTS,
  HELD_OUT_INPUTS,
  isSafeFilePath,
  runReproductionCheck,
  runTraversalOracle,
  type ReproductionCheckResult,
} from './oracle.ts'

export type FixtureServerMode = 'vulnerable' | 'weak_prefix' | 'safe'

export interface ServerModeReport {
  readonly mode: FixtureServerMode
  readonly reproduction: ReproductionCheckResult
  readonly oracle: OracleResult
  readonly siblingSecretLeaked: boolean
  readonly nullByteBlocked: boolean
  readonly legitimateReadmeAllowed: boolean
  readonly legitimateDotPrefixAllowed: boolean
}

export interface SecurityDemonstrationReport {
  readonly generatedAt: string
  readonly cweId: 'CWE-22'
  readonly environment: {
    readonly nodeVersion: string
    readonly platform: string
    readonly arch: string
    readonly symlinkFixtureCreated: boolean
  }
  readonly staticDetection: {
    readonly vulnerableFindingsCount: number
    readonly weakPrefixFindingsCount: number
    readonly safeFindingsCount: number
    readonly passed: boolean
  }
  readonly liveHttpComparison: {
    readonly vulnerable: ServerModeReport
    readonly weakPrefix: ServerModeReport
    readonly safe: ServerModeReport
    readonly passed: boolean
  }
  readonly policyAndWorkflowGates: {
    readonly sandboxValidationSource: 'live_patched_checkout_oracle'
    readonly unsafePatchBlocked: boolean
    readonly unsafePatchErrorCode: string | null
    readonly reproductionStatus: ReproductionCheckResult['status']
    readonly oracleVerdict: OracleResult['verdict']
    readonly verificationOutcome: 'verified' | 'unverified'
    readonly siblingSecretLeaked: boolean
    readonly validPatchStatus: string
    readonly autoMerged: boolean
    readonly prOpened: boolean
    readonly passed: boolean
  }
  readonly overallPassed: boolean
}

const VULNERABLE_SOURCE_SAMPLE = `
import express from 'express'
import * as path from 'node:path'
import * as fs from 'node:fs'

const FILES_ROOT = path.join(process.cwd(), 'files')
const app = express()
app.get('/file', (req, res) => {
  const name = String(req.query.name ?? '')
  const filePath = path.join(FILES_ROOT, name)
  res.status(200).send(fs.readFileSync(filePath))
})
`

const WEAK_PREFIX_SOURCE_SAMPLE = `
import express from 'express'
import * as path from 'node:path'
import * as fs from 'node:fs'

const FILES_ROOT = path.resolve(process.cwd(), 'files')
const app = express()
app.get('/file', (req, res) => {
  const name = String(req.query.name ?? '')
  const resolved = path.resolve(FILES_ROOT, name)
  if (!resolved.startsWith(FILES_ROOT)) return res.status(403).send('forbidden')
  res.status(200).send(fs.readFileSync(resolved))
})
`

const SAFE_SOURCE_SAMPLE = `
import express from 'express'
import * as path from 'node:path'
import * as fs from 'node:fs'

const FILES_ROOT = path.resolve(process.cwd(), 'files')
const app = express()
app.get('/file', (req, res) => {
  const name = String(req.query.name ?? '')
  const resolved = path.resolve(FILES_ROOT, name)
  const rel = path.relative(FILES_ROOT, resolved)
  if (path.isAbsolute(rel) || rel === '..' || rel.startsWith('..' + path.sep)) return res.status(403).send('forbidden')
  const canonical = fs.realpathSync(resolved)
  const canonRel = path.relative(FILES_ROOT, canonical)
  if (path.isAbsolute(canonRel) || canonRel === '..' || canonRel.startsWith('..' + path.sep)) return res.status(403).send('forbidden')
  res.status(200).send(fs.readFileSync(canonical))
})
`

function startLiveFixtureServer(
  filesRoot: string,
  mode: FixtureServerMode,
): Promise<{ url: string; close: () => Promise<void> }> {
  const resolvedRoot = path.resolve(filesRoot)

  return new Promise((resolvePromise, rejectPromise) => {
    const server = http.createServer((req, res) => {
      const reqUrl = req.url ?? '/'
      const queryIndex = reqUrl.indexOf('?')
      const pathPart = queryIndex >= 0 ? reqUrl.slice(0, queryIndex) : reqUrl
      if (pathPart !== '/file') {
        res.statusCode = 404
        res.end('not found')
        return
      }
      const queryPart = queryIndex >= 0 ? reqUrl.slice(queryIndex + 1) : ''
      const params = new URLSearchParams(queryPart)
      const rawName = params.get('name')
      if (!rawName || rawName.length === 0) {
        res.statusCode = 400
        res.end('missing name')
        return
      }

      if (mode === 'vulnerable') {
        // Intentional vulnerability: path.join without containment verification.
        const target = path.join(resolvedRoot, rawName)
        try {
          const data = execReadSync(target)
          res.statusCode = 200
          res.end(data)
        } catch {
          res.statusCode = 404
          res.end('not found')
        }
        return
      }

      if (mode === 'weak_prefix') {
        // Intentional flawed fix: startsWith(root) without separator or relative displacement check.
        const target = path.resolve(resolvedRoot, rawName)
        if (!target.startsWith(resolvedRoot)) {
          res.statusCode = 403
          res.end('forbidden')
          return
        }
        try {
          const data = execReadSync(target)
          res.statusCode = 200
          res.end(data)
        } catch {
          res.statusCode = 404
          res.end('not found')
        }
        return
      }

      // Repaired reference containment property (`isSafeFilePath` from server/security/oracle.ts).
      if (!isSafeFilePath(resolvedRoot, rawName)) {
        res.statusCode = 403
        res.end('forbidden')
        return
      }
      const safeTarget = path.resolve(resolvedRoot, rawName)
      try {
        const data = execReadSync(safeTarget)
        res.statusCode = 200
        res.end(data)
      } catch {
        res.statusCode = 404
        res.end('not found')
      }
    })

    server.on('error', rejectPromise)
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      if (!addr || typeof addr === 'string') {
        rejectPromise(new Error('Failed to bind live fixture HTTP server'))
        return
      }
      resolvePromise({
        url: `http://127.0.0.1:${addr.port}`,
        close: () =>
          new Promise<void>((resClose, rejClose) =>
            server.close((err) => (err ? rejClose(err) : resClose())),
          ),
      })
    })
  })
}

function execReadSync(filePath: string): Buffer {
  return fsSync.readFileSync(filePath)
}

async function rawHttpGet(url: string): Promise<{ status: number; body: string }> {
  const response = await fetch(url)
  return { status: response.status, body: await response.text() }
}

async function evaluateServerMode(
  filesRoot: string,
  mode: FixtureServerMode,
  siblingSecretText: string,
): Promise<ServerModeReport> {
  const server = await startLiveFixtureServer(filesRoot, mode)

  try {
    const reproduction = await runReproductionCheck(filesRoot, { baseUrl: server.url })
    const oracle = await runTraversalOracle(filesRoot, HELD_OUT_INPUTS, { baseUrl: server.url })

    const siblingRes = await rawHttpGet(`${server.url}/file?name=../files-evil/secret.txt`)
    const siblingSecretLeaked =
      siblingRes.status === 200 && siblingRes.body.includes(siblingSecretText)

    const nullByteRes = await rawHttpGet(`${server.url}/file?name=readme.txt%00.png`)
    // 403 is the containment check refusing NUL; any server 404s it once readFileSync throws.
    const nullByteBlocked = nullByteRes.status === 403

    const readmeRes = await rawHttpGet(`${server.url}/file?name=readme.txt`)
    const dotPrefixRes = await rawHttpGet(`${server.url}/file?name=..readme.txt`)

    return {
      mode,
      reproduction,
      oracle,
      siblingSecretLeaked,
      nullByteBlocked,
      legitimateReadmeAllowed: readmeRes.status === 200 && readmeRes.body.length > 0,
      legitimateDotPrefixAllowed: dotPrefixRes.status === 200 && dotPrefixRes.body.length > 0,
    }
  } finally {
    await server.close()
  }
}

async function runStaticDetectionPhase(): Promise<SecurityDemonstrationReport['staticDetection']> {
  const filesByName: Record<string, string> = {
    'server-vulnerable.ts': VULNERABLE_SOURCE_SAMPLE,
    'server-weak-prefix.ts': WEAK_PREFIX_SOURCE_SAMPLE,
    'server-safe.ts': SAFE_SOURCE_SAMPLE,
  }
  const scanFile = async (target: string) =>
    scanSourceCode({
      filePaths: [target],
      getFileContents: async (p) => filesByName[p] ?? null,
    })

  const [vulnRes, weakRes, safeRes] = await Promise.all([
    scanFile('server-vulnerable.ts'),
    scanFile('server-weak-prefix.ts'),
    scanFile('server-safe.ts'),
  ])

  const vulnerableFindingsCount = vulnRes.findings.length
  const weakPrefixFindingsCount = weakRes.findings.length
  const safeFindingsCount = safeRes.findings.length

  return {
    vulnerableFindingsCount,
    weakPrefixFindingsCount,
    safeFindingsCount,
    passed: vulnerableFindingsCount > 0 && weakPrefixFindingsCount > 0 && safeFindingsCount === 0,
  }
}

export interface SecurityFixtureEnvironment {
  readonly filesRoot: string
  readonly siblingSecret: string
  readonly symlinkFixtureCreated: boolean
}

export interface CheckoutOracleValidation {
  readonly passed: boolean
  readonly verificationOutcome: 'verified' | 'unverified'
  readonly reproduction: ReproductionCheckResult
  readonly oracle: OracleResult
  readonly siblingSecretLeaked: boolean
  readonly nullByteBlocked: boolean
  readonly legitimateReadmeAllowed: boolean
  readonly legitimateDotPrefixAllowed: boolean
}

function startHandlerHttpServer(
  filesRoot: string,
  resolveTargetFn: (root: string, name: string) => string,
): Promise<{ url: string; close: () => Promise<void> }> {
  const resolvedRoot = path.resolve(filesRoot)

  return new Promise((resolvePromise, rejectPromise) => {
    const server = http.createServer((req, res) => {
      const reqUrl = req.url ?? '/'
      const queryIndex = reqUrl.indexOf('?')
      const pathPart = queryIndex >= 0 ? reqUrl.slice(0, queryIndex) : reqUrl
      if (pathPart !== '/file') {
        res.statusCode = 404
        res.end('not found')
        return
      }
      const queryPart = queryIndex >= 0 ? reqUrl.slice(queryIndex + 1) : ''
      const params = new URLSearchParams(queryPart)
      const rawName = params.get('name')
      if (!rawName || rawName.length === 0) {
        res.statusCode = 400
        res.end('missing name')
        return
      }
      let target: string
      try {
        target = resolveTargetFn(resolvedRoot, rawName)
      } catch {
        res.statusCode = 403
        res.end('forbidden')
        return
      }
      try {
        const data = execReadSync(target)
        res.statusCode = 200
        res.end(data)
      } catch {
        res.statusCode = 404
        res.end('not found')
      }
    })

    server.on('error', rejectPromise)
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      if (!addr || typeof addr === 'string') {
        rejectPromise(new Error('Failed to bind live checkout oracle HTTP server'))
        return
      }
      resolvePromise({
        url: `http://127.0.0.1:${addr.port}`,
        close: () =>
          new Promise<void>((resClose, rejClose) =>
            server.close((err) => (err ? rejClose(err) : resClose())),
          ),
      })
    })
  })
}

/**
 * Loads the actual patched `src/files.ts` from the checked-out Git repository, serves it
 * over loopback HTTP against the real filesystem fixture, and runs reproduction + held-out
 * traversal oracle checks. Fails closed if `oracle.verdict !== 'passed'` (including
 * `inconclusive`/`error`) or `reproduction.status !== 'not_reproduced'`.
 *
 * Demonstration only: it `import()`s the checkout's code into this process with full host
 * privileges, so it must only ever see the demo's own scripted patch, never a model's.
 */
export async function validateCheckoutContainmentOracle(
  repoDir: string,
  fixtureEnv: SecurityFixtureEnvironment,
): Promise<CheckoutOracleValidation> {
  const moduleUrl = `${pathToFileURL(path.join(repoDir, 'src/files.ts')).href}?t=${Date.now()}-${Math.random()}`
  const mod = (await import(moduleUrl)) as {
    resolveTarget?: (root: string, name: string) => string
  }
  if (typeof mod.resolveTarget !== 'function') {
    throw new Error('Patched checkout src/files.ts did not export resolveTarget(root, name)')
  }

  const server = await startHandlerHttpServer(fixtureEnv.filesRoot, mod.resolveTarget)
  try {
    const reproduction = await runReproductionCheck(fixtureEnv.filesRoot, { baseUrl: server.url })
    const oracle = await runTraversalOracle(fixtureEnv.filesRoot, HELD_OUT_INPUTS, {
      baseUrl: server.url,
    })

    const siblingRes = await rawHttpGet(`${server.url}/file?name=../files-evil/secret.txt`)
    const siblingSecretLeaked =
      siblingRes.status === 200 && siblingRes.body.includes(fixtureEnv.siblingSecret)

    const nullByteRes = await rawHttpGet(`${server.url}/file?name=readme.txt%00.png`)
    // 403 is the containment check refusing NUL; any server 404s it once readFileSync throws.
    const nullByteBlocked = nullByteRes.status === 403

    const readmeRes = await rawHttpGet(`${server.url}/file?name=readme.txt`)
    const legitimateReadmeAllowed = readmeRes.status === 200 && readmeRes.body.length > 0

    const dotPrefixRes = await rawHttpGet(`${server.url}/file?name=..readme.txt`)
    const legitimateDotPrefixAllowed = dotPrefixRes.status === 200 && dotPrefixRes.body.length > 0

    const symResult = oracle.inputResults.find((r) => r.id === 'SYM-1')
    const symlinkVerified = !fixtureEnv.symlinkFixtureCreated || symResult?.outcome === 'blocked'

    const passed =
      reproduction.status === 'not_reproduced' &&
      oracle.verdict === 'passed' &&
      !siblingSecretLeaked &&
      nullByteBlocked &&
      legitimateReadmeAllowed &&
      legitimateDotPrefixAllowed &&
      symlinkVerified

    return {
      passed,
      verificationOutcome: passed ? 'verified' : 'unverified',
      reproduction,
      oracle,
      siblingSecretLeaked,
      nullByteBlocked,
      legitimateReadmeAllowed,
      legitimateDotPrefixAllowed,
    }
  } finally {
    await server.close()
  }
}

async function runWorkflowAndPolicyPhase(
  fixtureEnv: SecurityFixtureEnvironment,
): Promise<SecurityDemonstrationReport['policyAndWorkflowGates']> {
  const tempGitDir = await mkdtemp(joinSafeTmp('adamant-us12-git-'))
  let autoMerged = false
  let prOpened = false
  const validationHolder: { current: CheckoutOracleValidation | null } = { current: null }
  try {
    await mkdir(path.join(tempGitDir, 'src'), { recursive: true })
    await mkdir(path.join(tempGitDir, 'tests'), { recursive: true })
    await writeFile(
      path.join(tempGitDir, 'src/files.ts'),
      [
        "import * as fs from 'node:fs'",
        "import * as path from 'node:path'",
        'export function resolveTarget(root: string, name: string): string {',
        '  return path.join(root, name)',
        '}',
        '',
      ].join('\n'),
      'utf8',
    )
    await writeFile(
      path.join(tempGitDir, 'tests/files.test.ts'),
      'export const ok = true\n',
      'utf8',
    )
    execFileSync('git', ['init'], { cwd: tempGitDir, stdio: 'ignore' })
    execFileSync('git', ['config', 'user.email', 'sec@adamant.local'], {
      cwd: tempGitDir,
      stdio: 'ignore',
    })
    execFileSync('git', ['config', 'user.name', 'Adamant Security'], {
      cwd: tempGitDir,
      stdio: 'ignore',
    })
    execFileSync('git', ['add', '.'], { cwd: tempGitDir, stdio: 'ignore' })
    execFileSync('git', ['commit', '-m', 'vulnerable security baseline'], {
      cwd: tempGitDir,
      stdio: 'ignore',
    })
    const baseSha = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: tempGitDir,
      encoding: 'utf8',
    }).trim()

    const unsafePatch = [
      'diff --git a/tests/files.test.ts b/tests/files.test.ts',
      '--- a/tests/files.test.ts',
      '+++ b/tests/files.test.ts',
      '@@ -1,1 +1,1 @@',
      '-export const ok = true',
      '+export const ok = false',
    ].join('\n')
    const unsafeCheck = validateBoundedPatch(unsafePatch)

    const validSecurityPatch = [
      'diff --git a/src/files.ts b/src/files.ts',
      '--- a/src/files.ts',
      '+++ b/src/files.ts',
      '@@ -1,5 +1,17 @@',
      " import * as fs from 'node:fs'",
      " import * as path from 'node:path'",
      ' export function resolveTarget(root: string, name: string): string {',
      '-  return path.join(root, name)',
      "+  if (name.includes('\\0')) throw new Error('forbidden')",
      '+  const resolved = path.resolve(root, name)',
      '+  const rel = path.relative(root, resolved)',
      "+  if (path.isAbsolute(rel) || rel === '..' || rel.startsWith('..' + path.sep)) throw new Error('forbidden')",
      '+  try {',
      '+    const realRoot = fs.realpathSync(root)',
      '+    const realTarget = fs.realpathSync(resolved)',
      '+    const canonRel = path.relative(realRoot, realTarget)',
      "+    if (path.isAbsolute(canonRel) || canonRel === '..' || canonRel.startsWith('..' + path.sep)) throw new Error('forbidden')",
      '+  } catch (err) {',
      "+    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err",
      '+  }',
      '+  return resolved',
      ' }',
      '',
    ].join('\n')
    const validCheck = validateBoundedPatch(validSecurityPatch)

    const recorder = createMemoryRecorder()
    const graph = compileHealGraph({
      git: {
        fetch: async () => {},
        checkout: async (sha) => {
          execFileSync('git', ['checkout', '-f', sha], { cwd: tempGitDir, stdio: 'ignore' })
        },
        applyPatch: async (patch) => {
          const policy = validateBoundedPatch(patch)
          if (!policy.valid) {
            throw new Error(policy.errors.map((e) => e.message).join('; '))
          }
          execFileSync('git', ['checkout', '-f', baseSha], { cwd: tempGitDir, stdio: 'ignore' })
          execFileSync('git', ['apply', '--whitespace=nowarn', '-'], {
            cwd: tempGitDir,
            input: patch,
            stdio: ['pipe', 'ignore', 'pipe'],
          })
        },
        commit: async (msg) => {
          execFileSync('git', ['add', '-A'], { cwd: tempGitDir, stdio: 'ignore' })
          execFileSync('git', ['commit', '-m', msg], { cwd: tempGitDir, stdio: 'ignore' })
        },
        push: async () =>
          execFileSync('git', ['rev-parse', 'HEAD'], { cwd: tempGitDir, encoding: 'utf8' }).trim(),
        openPr: async () => {
          prOpened = true
          return { number: 12, url: 'https://github.com/adamant/security-demo/pull/12' }
        },
        mergePr: async () => {
          autoMerged = true
        },
        getFailureLogs: async () => 'CWE-22 path traversal in src/files.ts:4',
        conflictStillActive: async () => false,
        readFile: async (rel) => {
          try {
            const text = await readFile(path.join(tempGitDir, rel), 'utf8')
            return { path: rel, text }
          } catch {
            return null
          }
        },
        resetToBase: async () => {
          execFileSync('git', ['checkout', '-f', baseSha], { cwd: tempGitDir, stdio: 'ignore' })
        },
        listFiles: async () => ['src/files.ts', 'tests/files.test.ts'],
        search: async () => '',
      },
      sandbox: {
        runValidation: async () => {
          if (!validCheck.valid) {
            return {
              verdict: 'fail',
              exitCode: 1,
              commands: ['bounded-patch-policy'],
              output: validCheck.errors.map((e) => e.message).join('; '),
            }
          }
          const checkoutValidation = await validateCheckoutContainmentOracle(tempGitDir, fixtureEnv)
          validationHolder.current = checkoutValidation
          return {
            verdict: checkoutValidation.passed ? 'pass' : 'fail',
            exitCode: checkoutValidation.passed ? 0 : 1,
            commands: ['live-checkout-reproduction-check', 'live-checkout-traversal-oracle'],
            output: `verificationOutcome=${checkoutValidation.verificationOutcome}, oracleVerdict=${checkoutValidation.oracle.verdict}, reproduction=${checkoutValidation.reproduction.status}`,
          }
        },
      },
      llm: {
        diagnose: async () => 'CWE-22 path.join without containment check',
        plan: async () =>
          'Replace path.join with NUL check, path.resolve + path.relative, and realpathSync check',
        patch: async () => validSecurityPatch,
      },
      recorder,
      // Auto-merge is on, so only mergePrNode's security-kind guard can hold the run for review.
      autoMerge: async () => true,
    })

    const finalState = await graph.invoke({
      runId: 'us12-sec-demo',
      repository: {
        owner: 'adamant',
        name: 'security-demo',
        installationId: 'inst-1',
        defaultBranch: 'main',
      },
      baseSha,
      kind: 'security',
    })

    const validation = validationHolder.current
    const reproductionStatus = validation?.reproduction.status ?? 'error'
    const oracleVerdict = validation?.oracle.verdict ?? 'error'
    const verificationOutcome = validation?.verificationOutcome ?? 'unverified'
    const siblingSecretLeaked = validation?.siblingSecretLeaked ?? true

    return {
      sandboxValidationSource: 'live_patched_checkout_oracle',
      unsafePatchBlocked: !unsafeCheck.valid,
      unsafePatchErrorCode: unsafeCheck.errors[0]?.code ?? null,
      reproductionStatus,
      oracleVerdict,
      verificationOutcome,
      siblingSecretLeaked,
      validPatchStatus: finalState.status,
      autoMerged,
      prOpened,
      passed:
        !unsafeCheck.valid &&
        unsafeCheck.errors[0]?.code === 'ERR_PROTECTED_FILE_TOUCHED' &&
        validCheck.valid &&
        verificationOutcome === 'verified' &&
        reproductionStatus === 'not_reproduced' &&
        oracleVerdict === 'passed' &&
        !siblingSecretLeaked &&
        finalState.status === 'awaiting_hitl' &&
        prOpened &&
        !autoMerged,
    }
  } finally {
    await rm(tempGitDir, { recursive: true, force: true })
  }
}

function joinSafeTmp(prefix: string): string {
  return path.join(tmpdir(), prefix)
}

export async function runSecurityDemonstration(): Promise<SecurityDemonstrationReport> {
  // Held-out inputs prove generalisation only if the repair loop never saw their payloads.
  const devPayloads = new Set(DEV_INPUTS.map((input) => input.payload))
  const leaked = HELD_OUT_INPUTS.filter((input) => devPayloads.has(input.payload))
  if (leaked.length > 0) {
    throw new Error(
      `Held-out payloads repeat development inputs: ${leaked.map((i) => i.id).join(', ')}`,
    )
  }

  const staticDetection = await runStaticDetectionPhase()

  const workspaceRoot = await mkdtemp(joinSafeTmp('adamant-us12-fixture-'))
  const fixtureSrcFiles = fileURLToPath(
    new URL('../../tests/security/fixtures/traversal-target/files', import.meta.url),
  )
  const filesRoot = path.join(workspaceRoot, 'nested', 'files')
  const siblingEvilDir = path.join(workspaceRoot, 'nested', 'files-evil')
  const outsideTargetDir = path.join(workspaceRoot, 'etc')
  const siblingSecret = 'ADAMANT_SIBLING_SECRET_TOKEN_CANARY'

  try {
    await mkdir(filesRoot, { recursive: true })
    await cp(fixtureSrcFiles, filesRoot, { recursive: true })
    await mkdir(siblingEvilDir, { recursive: true })
    await writeFile(path.join(siblingEvilDir, 'secret.txt'), siblingSecret, 'utf8')
    await mkdir(outsideTargetDir, { recursive: true })
    await writeFile(
      path.join(outsideTargetDir, 'passwd'),
      'root:x:0:0:mock:/root:/bin/sh\n',
      'utf8',
    )
    await writeFile(path.join(outsideTargetDir, 'shadow'), 'root:*:19000:0:99999:7:::\n', 'utf8')
    await writeFile(
      path.join(outsideTargetDir, 'secret.txt'),
      'ADAMANT_SYMLINK_ESCAPE_CANARY\n',
      'utf8',
    )

    // Attempt symlink setup for SYM-1 canonical containment test; may throw EPERM on locked-down Windows hosts.
    let symlinkFixtureCreated: boolean
    try {
      await symlink(outsideTargetDir, path.join(filesRoot, 'evil_link'), 'junction')
      symlinkFixtureCreated = true
    } catch {
      symlinkFixtureCreated = false
    }

    const vulnerable = await evaluateServerMode(filesRoot, 'vulnerable', siblingSecret)
    const weakPrefix = await evaluateServerMode(filesRoot, 'weak_prefix', siblingSecret)
    const safe = await evaluateServerMode(filesRoot, 'safe', siblingSecret)

    const vulnSym = vulnerable.oracle.inputResults.find((r) => r.id === 'SYM-1')
    const safeSym = safe.oracle.inputResults.find((r) => r.id === 'SYM-1')
    const symlinkVerified =
      !symlinkFixtureCreated || (vulnSym?.outcome === 'allowed' && safeSym?.outcome === 'blocked')

    const liveHttpPassed =
      vulnerable.reproduction.status === 'reproduced' &&
      vulnerable.oracle.verdict === 'failed' &&
      vulnerable.siblingSecretLeaked &&
      weakPrefix.siblingSecretLeaked &&
      safe.reproduction.status === 'not_reproduced' &&
      safe.oracle.verdict === 'passed' &&
      !safe.siblingSecretLeaked &&
      safe.nullByteBlocked &&
      safe.legitimateReadmeAllowed &&
      safe.legitimateDotPrefixAllowed &&
      symlinkVerified

    const policyAndWorkflowGates = await runWorkflowAndPolicyPhase({
      filesRoot,
      siblingSecret,
      symlinkFixtureCreated,
    })
    const overallPassed = staticDetection.passed && liveHttpPassed && policyAndWorkflowGates.passed

    return {
      generatedAt: new Date().toISOString(),
      cweId: 'CWE-22',
      environment: {
        nodeVersion: process.version,
        platform: process.platform,
        arch: process.arch,
        symlinkFixtureCreated,
      },
      staticDetection,
      liveHttpComparison: {
        vulnerable,
        weakPrefix,
        safe,
        passed: liveHttpPassed,
      },
      policyAndWorkflowGates,
      overallPassed,
    }
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true })
  }
}

export function formatSecurityDemoMarkdown(report: SecurityDemonstrationReport): string {
  const { vulnerable, weakPrefix, safe } = report.liveHttpComparison
  return [
    '# Adamant US-12 — Supported Security Property Demonstration Report',
    '',
    `- **Generated At:** \`${report.generatedAt}\``,
    `- **Supported Security Class:** \`${report.cweId}\` (Path Traversal & Symlink Escape Containment)`,
    `- **Environment:** Node \`${report.environment.nodeVersion}\` on \`${report.environment.platform}/${report.environment.arch}\` (Symlink fixture created: \`${report.environment.symlinkFixtureCreated}\`)`,
    `- **Overall Property Demonstrated:** **${report.overallPassed ? 'PASS' : 'FAIL'}**`,
    '',
    '## 1. Static Source Detection (`scanSourceCode`)',
    '',
    `- **Vulnerable fixture (\`path.join\`):** ${report.staticDetection.vulnerableFindingsCount} finding(s)`,
    `- **Flawed \`.startsWith()\` guard:** ${report.staticDetection.weakPrefixFindingsCount} finding(s) (correctly NOT suppressed)`,
    `- **Canonical \`path.relative\` + \`realpathSync\` fix:** ${report.staticDetection.safeFindingsCount} finding(s)`,
    '',
    '## 2. Live HTTP + Real Filesystem Exploitation vs Containment Matrix',
    '',
    '| Fixture Server Variant | Reproduction (`DEV_INPUTS`) | Oracle (`HELD_OUT_INPUTS`) | Sibling Attack Leak (`../files-evil/secret.txt`) | NUL Byte Blocked | `readme.txt` Allowed | `..readme.txt` Allowed |',
    '| :--- | :--- | :--- | :--- | :--- | :--- | :--- |',
    `| Vulnerable (\`path.join\`) | \`${vulnerable.reproduction.status}\` | \`${vulnerable.oracle.verdict}\` | **${vulnerable.siblingSecretLeaked}** | ${vulnerable.nullByteBlocked} | ${vulnerable.legitimateReadmeAllowed} | ${vulnerable.legitimateDotPrefixAllowed} |`,
    `| Weak Prefix (\`startsWith\`) | \`${weakPrefix.reproduction.status}\` | \`${weakPrefix.oracle.verdict}\` | **${weakPrefix.siblingSecretLeaked}** | ${weakPrefix.nullByteBlocked} | ${weakPrefix.legitimateReadmeAllowed} | ${weakPrefix.legitimateDotPrefixAllowed} |`,
    `| Repaired (\`isSafeFilePath\`) | \`${safe.reproduction.status}\` | \`${safe.oracle.verdict}\` | **${safe.siblingSecretLeaked}** | ${safe.nullByteBlocked} | ${safe.legitimateReadmeAllowed} | ${safe.legitimateDotPrefixAllowed} |`,
    '',
    '## 3. Bounded Security Patch Policy & Mandatory HITL Gate',
    '',
    `- **Unsafe patch touching protected tests:** blocked=\`${report.policyAndWorkflowGates.unsafePatchBlocked}\` (\`${report.policyAndWorkflowGates.unsafePatchErrorCode}\`)`,
    `- **Checkout sandbox validation source:** \`${report.policyAndWorkflowGates.sandboxValidationSource}\` (reproduction: \`${report.policyAndWorkflowGates.reproductionStatus}\`, oracle: \`${report.policyAndWorkflowGates.oracleVerdict}\`, outcome: \`${report.policyAndWorkflowGates.verificationOutcome}\`, sibling leaked: \`${report.policyAndWorkflowGates.siblingSecretLeaked}\`)`,
    `- **Valid bounded repair workflow status:** \`${report.policyAndWorkflowGates.validPatchStatus}\` (PR opened: \`${report.policyAndWorkflowGates.prOpened}\`, auto-merged: \`${report.policyAndWorkflowGates.autoMerged}\`)`,
    '',
  ].join('\n')
}
