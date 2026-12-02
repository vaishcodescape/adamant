export interface ParsedValidationCounts {
  readonly total: number | null
  readonly passed: number | null
  readonly failed: number | null
  readonly skipped: number | null
  readonly partialSignal: boolean
}

/**
 * Parses test pass/fail/skip/total counts from standard Node test runner,
 * Vitest/Jest, Pytest, or Mocha stdout summaries without synthesizing counts
 * when output omits them.
 */
export function parseValidationOutputCounts(
  rawOutput: string | null | undefined,
): ParsedValidationCounts {
  if (typeof rawOutput !== 'string' || rawOutput.trim().length === 0) {
    return { total: null, passed: null, failed: null, skipped: null, partialSignal: false }
  }

  // Node native test runner: `ℹ tests N` from the spec reporter on a terminal, and `# tests N`
  // from the TAP reporter it uses everywhere else (CI, the sandbox).
  const nodeTests = rawOutput.match(/^(?:ℹ\s+|#\s+)?tests\s+(\d+)\s*$/im)
  const nodePass = rawOutput.match(/^(?:ℹ\s+|#\s+)?pass\s+(\d+)\s*$/im)
  const nodeFail = rawOutput.match(/^(?:ℹ\s+|#\s+)?fail\s+(\d+)\s*$/im)
  const nodeSkip = rawOutput.match(/^(?:ℹ\s+|#\s+)?skipped\s+(\d+)\s*$/im)
  if (nodeTests || nodePass || nodeFail) {
    const total = nodeTests ? Number(nodeTests[1]) : null
    const passed = nodePass ? Number(nodePass[1]) : null
    const failed = nodeFail ? Number(nodeFail[1]) : null
    const skipped = nodeSkip ? Number(nodeSkip[1]) : 0
    return {
      total: total ?? (passed !== null && failed !== null ? passed + failed + skipped : null),
      passed,
      failed,
      skipped: nodeSkip ? skipped : null,
      partialSignal: total === null || passed === null || failed === null,
    }
  }

  // Vitest summary: `Tests  1 failed | 9 passed | 2 skipped (12)` or `Tests  8 passed (8)`
  const vitestLine = rawOutput.match(/^\s*Tests\s+([^\n]+)$/im)
  if (vitestLine?.[1]) {
    const segment = vitestLine[1]
    const vPass = segment.match(/(\d+)\s+passed/i)
    const vFail = segment.match(/(\d+)\s+failed/i)
    const vSkip = segment.match(/(\d+)\s+skipped/i)
    const vTotal = segment.match(/\((\d+)\)/)
    if (vPass || vFail || vSkip || vTotal) {
      const passed = vPass ? Number(vPass[1]) : 0
      const failed = vFail ? Number(vFail[1]) : 0
      const skipped = vSkip ? Number(vSkip[1]) : 0
      const total = vTotal ? Number(vTotal[1]) : passed + failed + skipped
      return { total, passed, failed, skipped, partialSignal: !vTotal }
    }
  }

  // Pytest summary line: `=== 10 passed, 2 failed, 1 skipped in 1.23s ===`
  const pytestPass = rawOutput.match(/\b(\d+)\s+passed\b/i)
  const pytestFail = rawOutput.match(/\b(\d+)\s+failed\b/i)
  const pytestErr = rawOutput.match(/\b(\d+)\s+errors?\b/i)
  const pytestSkip = rawOutput.match(/\b(\d+)\s+skipped\b/i)
  if (pytestPass || pytestFail || pytestErr) {
    const passed = pytestPass ? Number(pytestPass[1]) : 0
    const failed = (pytestFail ? Number(pytestFail[1]) : 0) + (pytestErr ? Number(pytestErr[1]) : 0)
    const skipped = pytestSkip ? Number(pytestSkip[1]) : 0
    return {
      total: passed + failed + skipped,
      passed,
      failed,
      skipped,
      partialSignal: pytestErr !== null,
    }
  }

  // Mocha summary: `10 passing` / `2 failing` / `1 pending`
  const mochaPass = rawOutput.match(/\b(\d+)\s+passing\b/i)
  const mochaFail = rawOutput.match(/\b(\d+)\s+failing\b/i)
  const mochaSkip = rawOutput.match(/\b(\d+)\s+pending\b/i)
  if (mochaPass || mochaFail) {
    const passed = mochaPass ? Number(mochaPass[1]) : 0
    const failed = mochaFail ? Number(mochaFail[1]) : 0
    const skipped = mochaSkip ? Number(mochaSkip[1]) : 0
    return {
      total: passed + failed + skipped,
      passed,
      failed,
      skipped,
      partialSignal: false,
    }
  }

  return { total: null, passed: null, failed: null, skipped: null, partialSignal: false }
}

/**
 * The counts a sandbox run reported, for its audit event: only when the summary gave all of
 * total, passed and failed, so a reader never takes a partial summary for a complete one.
 */
export function exactTestCounts(
  output: string | null | undefined,
): { total: number; passed: number; failed: number; skipped?: number } | null {
  const counts = parseValidationOutputCounts(output)
  if (
    counts.partialSignal ||
    counts.total === null ||
    counts.passed === null ||
    counts.failed === null
  ) {
    return null
  }
  return {
    total: counts.total,
    passed: counts.passed,
    failed: counts.failed,
    ...(counts.skipped === null ? {} : { skipped: counts.skipped }),
  }
}
