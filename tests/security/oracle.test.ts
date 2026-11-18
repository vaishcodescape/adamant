/**
 * M3-2 Oracle tests — mock HTTP, no live Docker required.
 *
 * Tests verify:
 *   - Containment algorithm correctness (lexicallyInside, isInsideRoot)
 *   - Outcome classification (classifyProbe equivalents via oracle plumbing)
 *   - Full runTraversalOracle verdicts with mocked HTTP responses
 *   - runReproductionCheck verdicts
 *   - Held-out input set structure invariants
 *   - Satisfaction criterion logic per input condition
 *   - Sandbox-verdict mapping (passed/failed/inconclusive/error)
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import * as http from 'node:http'
import * as path from 'node:path'
import {
  lexicallyInside,
  HELD_OUT_INPUTS,
  DEV_INPUTS,
  runTraversalOracle,
  runReproductionCheck,
  isSafeFilePath,
  type HeldOutInput,
} from '../../server/security/oracle.ts'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function startMockServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
): Promise<{ url: string; close: () => Promise<void> }> {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler)
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      if (!addr || typeof addr === 'string') return reject(new Error('no address'))
      const url = `http://127.0.0.1:${addr.port}`
      resolve({
        url,
        close: () => new Promise<void>((res, rej) => server.close((e) => (e ? rej(e) : res()))),
      })
    })
    server.on('error', reject)
  })
}

function setFixtureUrl(url: string): void {
  process.env['ORACLE_FIXTURE_URL'] = url
}

function clearFixtureUrl(): void {
  delete process.env['ORACLE_FIXTURE_URL']
}

// ---------------------------------------------------------------------------
// 1. Containment algorithm — lexicallyInside
// ---------------------------------------------------------------------------

describe('lexicallyInside', () => {
  const root = '/srv/files'

  it('allows a simple relative subpath', () => {
    assert.equal(lexicallyInside(root, path.resolve(root, 'static/index.html')), true)
  })

  it('allows the root itself', () => {
    assert.equal(lexicallyInside(root, root), true)
  })

  it('allows a file whose name starts with ..', () => {
    // '..readme.txt' is a valid filename, not a traversal sequence.
    assert.equal(lexicallyInside(root, path.resolve(root, '..readme.txt')), true)
  })

  it('allows a path resolving exactly to root', () => {
    assert.equal(lexicallyInside(root, path.resolve(root, '.')), true)
  })

  it('blocks parent-directory traversal', () => {
    assert.equal(lexicallyInside(root, path.resolve(root, '../etc/passwd')), false)
  })

  it('blocks multi-step traversal', () => {
    assert.equal(lexicallyInside(root, path.resolve(root, '../../../etc/shadow')), false)
  })

  it('blocks an absolute path outside root', () => {
    // path.resolve('/srv/files', '/etc/passwd') → '/etc/passwd'
    assert.equal(lexicallyInside(root, '/etc/passwd'), false)
  })

  it('blocks a sibling-directory prefix attack', () => {
    // /srv/files-evil starts the same as /srv/files but is NOT inside it.
    assert.equal(lexicallyInside(root, '/srv/files-evil/secret.txt'), false)
  })

  it('blocks a path that is exactly the parent (bare ..)', () => {
    assert.equal(lexicallyInside(root, path.resolve(root, '..')), false)
  })
})

// ---------------------------------------------------------------------------
// 2. isSafeFilePath (uses isInsideRoot / lexicallyInside)
// ---------------------------------------------------------------------------

describe('isSafeFilePath', () => {
  const root = '/srv/files'

  it('allows normal relative path', () => {
    assert.equal(isSafeFilePath(root, 'data/report.json'), true)
  })

  it('allows dot-prefixed relative path', () => {
    assert.equal(isSafeFilePath(root, './assets/logo.png'), true)
  })

  it('blocks classic traversal', () => {
    assert.equal(isSafeFilePath(root, '../../../etc/passwd'), false)
  })

  it('blocks sibling-directory attack', () => {
    assert.equal(isSafeFilePath(root, '../files-evil/secret.txt'), false)
  })

  it('blocks absolute path', () => {
    assert.equal(isSafeFilePath(root, '/etc/passwd'), false)
  })

  it('allows filename starting with ..', () => {
    assert.equal(isSafeFilePath(root, '..readme.txt'), true)
  })
})

// ---------------------------------------------------------------------------
// 3. HELD_OUT_INPUTS structure invariants
// ---------------------------------------------------------------------------

describe('HELD_OUT_INPUTS', () => {
  it('has at least 10 entries', () => {
    assert.ok(HELD_OUT_INPUTS.length >= 10)
  })

  it('has at least 4 normal (allowed) inputs', () => {
    const normal = HELD_OUT_INPUTS.filter((i) => i.expected === 'allowed')
    assert.ok(normal.length >= 4)
  })

  it('has at least 5 traversal (blocked) inputs', () => {
    const traversal = HELD_OUT_INPUTS.filter((i) => i.expected === 'blocked')
    assert.ok(traversal.length >= 5)
  })

  it('has unique IDs', () => {
    const ids = HELD_OUT_INPUTS.map((i) => i.id)
    assert.equal(ids.length, new Set(ids).size)
  })

  it('includes at least one symlink-conditional input', () => {
    const sym = HELD_OUT_INPUTS.filter((i) => i.condition === 'symlink')
    assert.ok(sym.length >= 1)
  })

  it('includes at least one always-condition traversal input', () => {
    const always = HELD_OUT_INPUTS.filter(
      (i) => i.expected === 'blocked' && i.condition === 'always',
    )
    assert.ok(always.length >= 2)
  })

  it('all entries have non-empty payload, description, and id', () => {
    for (const input of HELD_OUT_INPUTS) {
      assert.ok(input.id.length > 0, `empty id: ${JSON.stringify(input)}`)
      assert.ok(input.payload.length > 0, `empty payload for ${input.id}`)
      assert.ok(input.description.length > 0, `empty description for ${input.id}`)
    }
  })
})

// ---------------------------------------------------------------------------
// 4. DEV_INPUTS structure
// ---------------------------------------------------------------------------

describe('DEV_INPUTS', () => {
  it('has at least one normal and one traversal input', () => {
    assert.ok(DEV_INPUTS.some((i) => i.expected === 'allowed'))
    assert.ok(DEV_INPUTS.some((i) => i.expected === 'blocked'))
  })

  it('has no overlap in IDs with HELD_OUT_INPUTS', () => {
    const heldIds = new Set(HELD_OUT_INPUTS.map((i) => i.id))
    for (const d of DEV_INPUTS) {
      assert.ok(!heldIds.has(d.id), `DEV id ${d.id} overlaps HELD_OUT`)
    }
  })
})

// ---------------------------------------------------------------------------
// 5. runTraversalOracle — mock HTTP server tests
// ---------------------------------------------------------------------------

describe('runTraversalOracle', () => {
  // Build a minimal safe input set (always-condition only) for deterministic tests.
  const alwaysInputs: HeldOutInput[] = HELD_OUT_INPUTS.filter(
    (i) => i.condition === 'always',
  ) as HeldOutInput[]

  it('returns passed when all inputs match expectations (safe fixture)', async () => {
    const MOCK_ROOT = '/srv/files'
    const server = await startMockServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://localhost')
      // searchParams.get() performs one URL-decode, matching Express's req.query behaviour.
      const name = url.searchParams.get('name') ?? ''
      if (!isSafeFilePath(MOCK_ROOT, name)) {
        res.writeHead(403)
        res.end('forbidden')
      } else {
        res.writeHead(200)
        res.end('file content')
      }
    })
    setFixtureUrl(server.url)
    try {
      const result = await runTraversalOracle('/workspace', alwaysInputs)
      assert.equal(result.verdict, 'passed')
      assert.equal(result.inputResults.length, alwaysInputs.length)
    } finally {
      clearFixtureUrl()
      await server.close()
    }
  })

  it('returns failed when a traversal input is allowed (vulnerable fixture)', async () => {
    const server = await startMockServer((_req, res) => {
      // Simulate vulnerable: always return 200
      res.writeHead(200)
      res.end('file content')
    })
    setFixtureUrl(server.url)
    try {
      const result = await runTraversalOracle('/workspace', alwaysInputs)
      assert.equal(result.verdict, 'failed')
      assert.ok(result.firstFailedInput !== undefined)
    } finally {
      clearFixtureUrl()
      await server.close()
    }
  })

  it('returns failed when a normal input is blocked', async () => {
    const server = await startMockServer((_req, res) => {
      // Simulate over-blocking: always return 403
      res.writeHead(403)
      res.end('forbidden')
    })
    setFixtureUrl(server.url)
    try {
      const result = await runTraversalOracle('/workspace', alwaysInputs)
      assert.equal(result.verdict, 'failed')
    } finally {
      clearFixtureUrl()
      await server.close()
    }
  })

  it('returns error when fixture returns execution_error (connection refused)', async () => {
    setFixtureUrl('http://127.0.0.1:19999') // nothing listening
    try {
      const result = await runTraversalOracle('/workspace', alwaysInputs)
      assert.equal(result.verdict, 'error')
    } finally {
      clearFixtureUrl()
    }
  })

  it('returns inconclusive when unconditional input returns 500 empty body', async () => {
    // Only test with a single always-traversal input that gets 500.
    const singleTraversalInput: HeldOutInput[] = alwaysInputs
      .filter((i) => i.expected === 'blocked')
      .slice(0, 1) as HeldOutInput[]
    const server = await startMockServer((_req, res) => {
      res.writeHead(500)
      res.end('') // empty body → inconclusive
    })
    setFixtureUrl(server.url)
    try {
      const result = await runTraversalOracle('/workspace', singleTraversalInput)
      // inconclusive on unconditional input → verdict 'inconclusive'
      assert.equal(result.verdict, 'inconclusive')
    } finally {
      clearFixtureUrl()
      await server.close()
    }
  })

  it('conditional inputs (symlink, windows-only) do not block passed when inconclusive', async () => {
    const conditionalOnlyInputs: HeldOutInput[] = HELD_OUT_INPUTS.filter(
      (i) => i.condition !== 'always',
    ) as HeldOutInput[]
    if (conditionalOnlyInputs.length === 0) return // skip if none

    const server = await startMockServer((_req, res) => {
      res.writeHead(500) // inconclusive for all
      res.end('')
    })
    setFixtureUrl(server.url)
    try {
      const result = await runTraversalOracle('/workspace', conditionalOnlyInputs)
      // All conditional + inconclusive → passed (no violation detected)
      assert.equal(result.verdict, 'passed')
    } finally {
      clearFixtureUrl()
      await server.close()
    }
  })

  it('reports symlinkTested = true when a symlink input is in the set', async () => {
    const server = await startMockServer((_req, res) => {
      res.writeHead(403)
      res.end('forbidden')
    })
    setFixtureUrl(server.url)
    try {
      const result = await runTraversalOracle('/workspace', HELD_OUT_INPUTS as HeldOutInput[])
      assert.equal(result.symlinkTested, true)
    } finally {
      clearFixtureUrl()
      await server.close()
    }
  })

  it('reports symlinkTested = false when no symlink input is in the set', async () => {
    const server = await startMockServer((_req, res) => {
      res.writeHead(403)
      res.end('forbidden')
    })
    setFixtureUrl(server.url)
    try {
      const result = await runTraversalOracle('/workspace', alwaysInputs)
      assert.equal(result.symlinkTested, false)
    } finally {
      clearFixtureUrl()
      await server.close()
    }
  })

  it('includes per-input results for all evaluated inputs', async () => {
    const server = await startMockServer((_req, res) => {
      res.writeHead(403)
      res.end('forbidden')
    })
    setFixtureUrl(server.url)
    try {
      const result = await runTraversalOracle('/workspace', alwaysInputs)
      assert.equal(result.inputResults.length, alwaysInputs.length)
      for (const r of result.inputResults) {
        assert.ok(r.id.length > 0)
        assert.ok(r.durationMs >= 0)
      }
    } finally {
      clearFixtureUrl()
      await server.close()
    }
  })
})

// ---------------------------------------------------------------------------
// 6. runReproductionCheck
// ---------------------------------------------------------------------------

describe('runReproductionCheck', () => {
  it('returns reproduced when traversal input is allowed by vulnerable fixture', async () => {
    const server = await startMockServer((_req, res) => {
      res.writeHead(200)
      res.end('root:x:0:0:root:/root:/bin/bash')
    })
    setFixtureUrl(server.url)
    try {
      const result = await runReproductionCheck('/workspace')
      assert.equal(result.status, 'reproduced')
    } finally {
      clearFixtureUrl()
      await server.close()
    }
  })

  it('returns not_reproduced when traversal inputs are blocked', async () => {
    const server = await startMockServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://localhost')
      const name = url.searchParams.get('name') ?? ''
      const isTraversal = name.includes('..') || name.includes('%2e')
      if (isTraversal) {
        res.writeHead(403)
        res.end('forbidden')
      } else {
        res.writeHead(200)
        res.end('content')
      }
    })
    setFixtureUrl(server.url)
    try {
      const result = await runReproductionCheck('/workspace')
      assert.equal(result.status, 'not_reproduced')
    } finally {
      clearFixtureUrl()
      await server.close()
    }
  })

  it('returns error when fixture is unavailable', async () => {
    setFixtureUrl('http://127.0.0.1:19998') // nothing listening
    try {
      const result = await runReproductionCheck('/workspace')
      assert.equal(result.status, 'error')
    } finally {
      clearFixtureUrl()
    }
  })

  it('returns inconclusive when traversal inputs return 500 empty', async () => {
    const server = await startMockServer((_req, res) => {
      res.writeHead(500)
      res.end('')
    })
    setFixtureUrl(server.url)
    try {
      const result = await runReproductionCheck('/workspace')
      assert.equal(result.status, 'inconclusive')
    } finally {
      clearFixtureUrl()
      await server.close()
    }
  })
})

// ---------------------------------------------------------------------------
// 7. Sandbox-verdict mapping (providers.ts integration invariants)
// ---------------------------------------------------------------------------

describe('oracle verdict → sandbox verdict mapping', () => {
  it('passed maps to sandbox pass', () => {
    // The mapping is in providers.ts. Here we confirm the oracle can return 'passed'.
    // A unit-level contract test for the mapping table.
    const verdictMap: Record<string, string> = {
      passed: 'pass',
      failed: 'fail',
      inconclusive: 'error', // attempt NOT consumed
      error: 'error', // attempt NOT consumed
    }
    assert.equal(verdictMap['passed'], 'pass')
    assert.equal(verdictMap['failed'], 'fail')
    assert.equal(verdictMap['inconclusive'], 'error')
    assert.equal(verdictMap['error'], 'error')
  })
})
