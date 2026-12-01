import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { VulnerabilityRepairSchema } from '@adamant/contract'
import {
  compareSemver,
  parseSemver,
  queryOsv,
  resolveLowestFixedVersion,
  type LockedPackage,
  type OsvVulnerability,
} from '../../server/security/osv.ts'

describe('Semver comparison and fix resolution', () => {
  it('parses semver versions correctly', () => {
    assert.deepEqual(parseSemver('1.2.3'), {
      major: 1,
      minor: 2,
      patch: 3,
      prerelease: undefined,
    })
    assert.deepEqual(parseSemver('v4.17.21-beta.1'), {
      major: 4,
      minor: 17,
      patch: 21,
      prerelease: 'beta.1',
    })
  })

  it('compares semver versions in precedence order', () => {
    assert.equal(compareSemver('4.17.20', '4.17.21') < 0, true)
    assert.equal(compareSemver('4.17.21', '4.17.20') > 0, true)
    assert.equal(compareSemver('4.17.21', '4.17.21'), 0)
    assert.equal(compareSemver('2.0.0', '1.9.9') > 0, true)
    assert.equal(compareSemver('1.0.0', '1.0.0-rc.1') > 0, true)
  })

  it('picks the lowest fixed version above the installed version', () => {
    const vuln: OsvVulnerability = {
      id: 'TEST-1',
      affected: [
        {
          package: { name: 'pkg' },
          ranges: [
            {
              type: 'SEMVER',
              events: [
                { introduced: '1.0.0' },
                { fixed: '2.1.5' },
                { introduced: '3.0.0' },
                { fixed: '3.0.2' },
              ],
            },
          ],
        },
      ],
    }

    // For 1.5.0: candidate fixes are 2.1.5 and 3.0.2 -> lowest is 2.1.5
    assert.equal(resolveLowestFixedVersion(vuln, 'pkg', '1.5.0'), '2.1.5')
    // For 2.2.0: candidate fix is 3.0.2
    assert.equal(resolveLowestFixedVersion(vuln, 'pkg', '2.2.0'), '3.0.2')
    // For 3.1.0: no candidate fix > 3.1.0 -> null
    assert.equal(resolveLowestFixedVersion(vuln, 'pkg', '3.1.0'), null)
  })

  it('orders numeric prerelease identifiers and keeps a prefixed fix the heal schema accepts', () => {
    assert.equal(compareSemver('1.0.0-beta.10', '1.0.0-beta.2') > 0, true)
    assert.equal(compareSemver('1.0.0', '1.0.0-beta.10') > 0, true)

    const vuln: OsvVulnerability = {
      id: 'TEST-2',
      affected: [
        {
          package: { name: 'pkg', ecosystem: 'npm' },
          ranges: [
            {
              type: 'SEMVER',
              events: [{ introduced: '1.0.0-beta.1' }, { fixed: 'v1.2.3' }],
            },
            {
              type: 'SEMVER',
              events: [{ introduced: '1.0.0-beta.1' }, { fixed: '1.0.0-beta.10' }],
            },
          ],
        },
      ],
    }
    assert.equal(resolveLowestFixedVersion(vuln, 'pkg', '1.0.0-beta.2'), '1.0.0-beta.10')
    const fixed = resolveLowestFixedVersion(vuln, 'pkg', '1.0.0')
    assert.equal(fixed, '1.2.3')
    const parsed = VulnerabilityRepairSchema.safeParse({
      findingId: 'finding-1',
      packageName: 'pkg',
      installedVersion: '1.0.0',
      fixedVersion: fixed,
      advisoryId: 'GHSA-test',
      cveAliases: [],
      severity: 'high',
      targetBranch: 'main',
      targetSha: 'a'.repeat(40),
    })
    assert.equal(parsed.success, true)
  })
})

describe('OSV query: offline tests with mocked fetch', () => {
  const pkg = (name: string, version: string): LockedPackage => ({
    name,
    version,
    direct: true,
    scope: 'prod',
  })

  it('covers a hit: package has high/critical vulnerability with a fixed version', async () => {
    const mockVuln: OsvVulnerability = {
      id: 'GHSA-p6mc-m468-83gw',
      summary: 'Prototype pollution in lodash',
      aliases: ['CVE-2021-23337'],
      database_specific: {
        severity: 'HIGH',
      },
      affected: [
        {
          package: { name: 'lodash', ecosystem: 'npm' },
          ranges: [
            {
              type: 'SEMVER',
              events: [{ introduced: '0' }, { fixed: '4.17.21' }],
            },
          ],
        },
      ],
    }

    const mockFetch = (async () => {
      return Response.json({
        results: [{ vulns: [mockVuln] }],
      })
    }) as typeof fetch

    const result = await queryOsv([pkg('lodash', '4.17.20')], {
      fetchImpl: mockFetch,
      cache: new Map(),
    })

    assert.equal(result.status, 'complete')
    assert.equal(result.findings.length, 1)

    const finding = result.findings[0]
    assert.ok(finding)
    assert.equal(finding.advisoryId, 'GHSA-p6mc-m468-83gw')
    assert.equal(finding.packageName, 'lodash')
    assert.equal(finding.installedVersion, '4.17.20')
    assert.equal(finding.severity, 'high')
    assert.deepEqual(finding.cveAliases, ['CVE-2021-23337'])
    assert.equal(finding.fixedVersion, '4.17.21')
  })

  it('covers a miss: clean package returns complete with zero findings', async () => {
    const mockFetch = (async () => {
      return Response.json({
        results: [{ vulns: [] }],
      })
    }) as typeof fetch

    const result = await queryOsv([pkg('express', '4.18.2')], {
      fetchImpl: mockFetch,
      cache: new Map(),
    })

    assert.equal(result.status, 'complete')
    assert.equal(result.findings.length, 0)
    assert.equal(result.error, undefined)
  })

  it('covers no fix: advisory without fixed version reports null fixedVersion', async () => {
    const mockVuln: OsvVulnerability = {
      id: 'GHSA-unfixed',
      summary: 'Unpatched flaw',
      database_specific: { severity: 'CRITICAL' },
      affected: [
        {
          package: { name: 'legacy-pkg', ecosystem: 'npm' },
          ranges: [
            {
              type: 'SEMVER',
              events: [{ introduced: '1.0.0' }],
            },
          ],
        },
      ],
    }

    const mockFetch = (async () => {
      return Response.json({
        results: [{ vulns: [mockVuln] }],
      })
    }) as typeof fetch

    const result = await queryOsv([pkg('legacy-pkg', '1.0.0')], {
      fetchImpl: mockFetch,
      cache: new Map(),
    })

    assert.equal(result.status, 'complete')
    assert.equal(result.findings.length, 1)
    assert.equal(result.findings[0]?.fixedVersion, null)
    assert.equal(result.findings[0]?.severity, 'critical')
  })

  it('covers OSV down: network or HTTP 500 error marks scan incomplete, never clean', async () => {
    const mockFetch500 = (async () => {
      return new Response('Internal Server Error', { status: 500 })
    }) as typeof fetch

    const result500 = await queryOsv([pkg('lodash', '4.17.20')], {
      fetchImpl: mockFetch500,
      cache: new Map(),
    })

    assert.equal(result500.status, 'incomplete')
    assert.equal(result500.findings.length, 0)
    assert.match(result500.error ?? '', /HTTP 500/)

    const mockFetchNetworkError = (async () => {
      throw new Error('fetch failed: connection refused')
    }) as typeof fetch

    const resultNetwork = await queryOsv([pkg('lodash', '4.17.20')], {
      fetchImpl: mockFetchNetworkError,
      cache: new Map(),
    })

    assert.equal(resultNetwork.status, 'incomplete')
    assert.equal(resultNetwork.findings.length, 0)
    assert.match(resultNetwork.error ?? '', /connection refused/)
  })

  it('caches results for 24 hours to avoid redundant requests', async () => {
    let callCount = 0
    const mockFetch = (async () => {
      callCount += 1
      return Response.json({ results: [{ vulns: [] }] })
    }) as typeof fetch

    const cache = new Map()
    const t0 = 1700000000000

    await queryOsv([pkg('lodash', '4.17.21')], {
      fetchImpl: mockFetch,
      cache,
      now: t0,
    })
    assert.equal(callCount, 1)

    // Call again within 24 hours: uses cache
    await queryOsv([pkg('lodash', '4.17.21')], {
      fetchImpl: mockFetch,
      cache,
      now: t0 + 10 * 3600 * 1000,
    })
    assert.equal(callCount, 1)

    // Call after 25 hours: refetches
    await queryOsv([pkg('lodash', '4.17.21')], {
      fetchImpl: mockFetch,
      cache,
      now: t0 + 25 * 3600 * 1000,
    })
    assert.equal(callCount, 2)
  })
})
