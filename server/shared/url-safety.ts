import { isIP } from 'node:net'

function isPrivateIpv4Octets(octets: readonly [number, number, number, number]): boolean {
  const [a, b] = octets
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 169 && b === 254) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  if (a === 192 && b === 0) return true
  if (a === 198 && (b === 18 || b === 19)) return true
  if (a >= 224) return true
  return false
}

function parseIpv4(host: string): readonly [number, number, number, number] | null {
  const parts = host.split('.')
  if (parts.length !== 4) return null
  const nums: number[] = []
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null
    const val = Number.parseInt(part, 10)
    if (val < 0 || val > 255) return null
    nums.push(val)
  }
  return [nums[0] ?? 0, nums[1] ?? 0, nums[2] ?? 0, nums[3] ?? 0]
}

/**
 * True when `hostname` resolves syntactically to loopback, RFC1918 private networks,
 * cloud metadata link-local addresses (`169.254.169.254`, `fe80::`, `::ffff:*`), or local suffixes.
 */
export function isPrivateOrMetadataHostname(rawHostname: string): boolean {
  const stripped = rawHostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '')
  if (!stripped) return true

  if (
    stripped === 'localhost' ||
    stripped.endsWith('.localhost') ||
    stripped.endsWith('.local') ||
    stripped.endsWith('.internal')
  ) {
    return true
  }

  const ipv4 = parseIpv4(stripped)
  if (ipv4) return isPrivateIpv4Octets(ipv4)

  if (isIP(stripped) === 6 || stripped.includes(':')) {
    if (stripped === '::' || stripped === '::1' || /^0*:0*:0*:0*:0*:0*:0*:[01]$/.test(stripped)) {
      return true
    }
    const bareZone = stripped.split('%')[0] ?? stripped
    // IPv4-mapped IPv6 addresses: both `::ffff:127.0.0.1` and WHATWG normalized `::ffff:7f00:1`.
    const dottedMapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(bareZone)
    if (dottedMapped?.[1]) {
      const parsed = parseIpv4(dottedMapped[1])
      return parsed ? isPrivateIpv4Octets(parsed) : true
    }
    const hexMapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(bareZone)
    if (hexMapped?.[1] && hexMapped[2]) {
      const hi = Number.parseInt(hexMapped[1], 16)
      const lo = Number.parseInt(hexMapped[2], 16)
      return isPrivateIpv4Octets([(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff])
    }
    // Unique local (`fc00::/7` -> fc/fd) and link-local (`fe80::/10` -> fe8/fe9/fea/feb).
    const firstHextet = bareZone.split(':')[0] ?? ''
    if (/^(?:fc|fd)[0-9a-f]{2}$/i.test(firstHextet) || /^fe[89ab][0-9a-f]$/i.test(firstHextet)) {
      return true
    }
  }

  return false
}

export class UnsafeOutboundUrlError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'UnsafeOutboundUrlError'
  }
}

/**
 * Validates an outbound service base URL (`https:` only, no embedded credentials, no private/metadata hosts).
 */
export function validateSafeOutboundHttpsUrl(
  rawUrl: string,
  options: { readonly label?: string } = {},
): string {
  const label = options.label ?? 'URL'
  let parsed: URL
  try {
    parsed = new URL(rawUrl.trim())
  } catch {
    throw new UnsafeOutboundUrlError(`${label} is not a valid URL.`)
  }
  if (parsed.protocol !== 'https:') {
    throw new UnsafeOutboundUrlError(`${label} must use https:.`)
  }
  if (parsed.username || parsed.password) {
    throw new UnsafeOutboundUrlError(`${label} must not contain embedded credentials.`)
  }
  if (parsed.search || parsed.hash) {
    throw new UnsafeOutboundUrlError(`${label} must not contain query or fragment parameters.`)
  }
  if (isPrivateOrMetadataHostname(parsed.hostname)) {
    throw new UnsafeOutboundUrlError(`${label} points to a disallowed local or metadata host.`)
  }
  return parsed.toString().replace(/\/$/, '')
}

/**
 * Validates untrusted metadata links (webhook `html_url`, etc.), dropping non-https,
 * credentialed, or private/metadata destinations before storing or presenting them.
 */
export function sanitizeUntrustedExternalUrl(value: unknown, maxLength = 500): string | undefined {
  if (typeof value !== 'string') return undefined
  let parsed: URL
  try {
    parsed = new URL(value.trim())
  } catch {
    return undefined
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return undefined
  if (isPrivateOrMetadataHostname(parsed.hostname)) return undefined
  return parsed.toString().slice(0, maxLength)
}
