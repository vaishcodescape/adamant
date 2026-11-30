import assert from 'node:assert/strict'
import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { describe, it } from 'node:test'
import { isSafeFilePath } from '../../server/security/oracle.ts'
import {
  formatSecurityDemoMarkdown,
  runSecurityDemonstration,
  validateCheckoutContainmentOracle,
} from '../../server/security/demonstrate.ts'

describe('US-12 supported security property demonstration', () => {
  it('blocks NUL bytes in isSafeFilePath containment check', () => {
    assert.equal(isSafeFilePath('/srv/files', 'readme.txt\0.png'), false)
    assert.equal(isSafeFilePath('/srv/files', 'static/index.html'), true)
  })

  it('refuses a not-yet-existing file reached through a symlink that leaves the root', async (t) => {
    const base = await mkdtemp(path.join(tmpdir(), 'adamant-us12-symlink-'))
    t.after(() => rm(base, { recursive: true, force: true }))
    const root = path.join(base, 'files')
    const outside = path.join(base, 'outside')
    await mkdir(root, { recursive: true })
    await mkdir(outside, { recursive: true })
    try {
      await symlink(outside, path.join(root, 'link'), 'dir')
    } catch {
      t.skip('symlinks are not available on this host')
      return
    }
    assert.equal(isSafeFilePath(root, 'link/newfile.txt'), false)
    assert.equal(isSafeFilePath(root, 'fresh/newfile.txt'), true)
  })

  it('proves vulnerable failure, weak-prefix sibling bypass, safe containment, bounded patch gate, and mandatory HITL end-to-end', async () => {
    const report = await runSecurityDemonstration()
    assert.equal(report.overallPassed, true)

    // Static scanner flags vulnerable + weak .startsWith() and clears canonical path.relative + realpath
    assert.equal(report.staticDetection.passed, true)
    assert.ok(report.staticDetection.vulnerableFindingsCount > 0)
    assert.ok(report.staticDetection.weakPrefixFindingsCount > 0)
    assert.equal(report.staticDetection.safeFindingsCount, 0)

    // Vulnerable & weak prefix both leak sibling secret file; safe containment blocks all attacks & allows normal files
    assert.equal(report.liveHttpComparison.vulnerable.reproduction.status, 'reproduced')
    assert.equal(report.liveHttpComparison.vulnerable.oracle.verdict, 'failed')
    assert.equal(report.liveHttpComparison.vulnerable.siblingSecretLeaked, true)

    assert.equal(report.liveHttpComparison.weakPrefix.siblingSecretLeaked, true)

    assert.equal(report.liveHttpComparison.safe.reproduction.status, 'not_reproduced')
    assert.equal(report.liveHttpComparison.safe.oracle.verdict, 'passed')
    assert.equal(report.liveHttpComparison.safe.siblingSecretLeaked, false)
    assert.equal(report.liveHttpComparison.safe.nullByteBlocked, true)
    assert.equal(report.liveHttpComparison.safe.legitimateReadmeAllowed, true)
    assert.equal(report.liveHttpComparison.safe.legitimateDotPrefixAllowed, true)

    // Policy rejects protected-file edits; valid security run executes live checkout oracle and enters awaiting_hitl without auto-merge
    assert.equal(
      report.policyAndWorkflowGates.sandboxValidationSource,
      'live_patched_checkout_oracle',
    )
    assert.equal(report.policyAndWorkflowGates.unsafePatchBlocked, true)
    assert.equal(report.policyAndWorkflowGates.reproductionStatus, 'not_reproduced')
    assert.equal(report.policyAndWorkflowGates.oracleVerdict, 'passed')
    assert.equal(report.policyAndWorkflowGates.verificationOutcome, 'verified')
    assert.equal(report.policyAndWorkflowGates.siblingSecretLeaked, false)
    assert.equal(report.policyAndWorkflowGates.validPatchStatus, 'awaiting_hitl')
    assert.equal(report.policyAndWorkflowGates.autoMerged, false)

    const md = formatSecurityDemoMarkdown(report)
    assert.match(md, /Overall Property Demonstrated:\*\* \*\*PASS\*\*/)
    assert.match(md, /live_patched_checkout_oracle/)
  })

  it('fails closed (unverified) when patched checkout contains vulnerable path.join or weak startsWith prefix check', async () => {
    const tmp = await mkdtemp(path.join(tmpdir(), 'adamant-us12-neg-'))
    const filesRoot = path.join(tmp, 'nested', 'files')
    const siblingEvilDir = path.join(tmp, 'nested', 'files-evil')
    const checkoutDir = path.join(tmp, 'checkout')
    const siblingSecret = 'ADAMANT_NEG_CANARY_TOKEN'
    try {
      await mkdir(filesRoot, { recursive: true })
      await cp(path.resolve('tests/security/fixtures/traversal-target/files'), filesRoot, {
        recursive: true,
      })
      await mkdir(siblingEvilDir, { recursive: true })
      await writeFile(path.join(siblingEvilDir, 'secret.txt'), siblingSecret, 'utf8')
      await mkdir(path.join(checkoutDir, 'src'), { recursive: true })

      // Weak startsWith patch still fails closed
      await writeFile(
        path.join(checkoutDir, 'src/files.ts'),
        [
          "import * as path from 'node:path'",
          'export function resolveTarget(root: string, name: string): string {',
          '  const target = path.resolve(root, name)',
          "  if (!target.startsWith(root)) throw new Error('forbidden')",
          '  return target',
          '}',
        ].join('\n'),
        'utf8',
      )

      const res = await validateCheckoutContainmentOracle(checkoutDir, {
        filesRoot,
        siblingSecret,
        symlinkFixtureCreated: false,
      })
      assert.equal(res.passed, false)
      assert.equal(res.verificationOutcome, 'unverified')
      assert.equal(res.oracle.verdict, 'failed')
      assert.equal(res.siblingSecretLeaked, true)
    } finally {
      await rm(tmp, { recursive: true, force: true })
    }
  })
})
