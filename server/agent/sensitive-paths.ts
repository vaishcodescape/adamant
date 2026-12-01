import path from 'node:path'

const SAFE_ENV_TEMPLATE_BASENAMES = new Set([
  '.env.example',
  '.env.sample',
  '.env.template',
  '.env.dist',
])

const SENSITIVE_BASENAMES = new Set([
  '.npmrc',
  '.pypirc',
  '.netrc',
  'id_rsa',
  'id_ed25519',
  'id_ecdsa',
  'id_dsa',
])

const SENSITIVE_EXTENSIONS = ['.pem', '.key', '.p12', '.pfx', '.kdbx']

/**
 * True when `relPath` refers to an environment, private-key, token, or VCS metadata file
 * that must not be exposed to external LLM provider prompts even if tracked in a repository.
 */
export function isSensitiveRepositoryFile(relPath: string): boolean {
  const normalized = relPath.replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase()
  if (!normalized) return false
  const segments = normalized.split('/')
  if (segments.includes('..') || segments.includes('.git')) return true

  const base = path.posix.basename(normalized)
  if (SAFE_ENV_TEMPLATE_BASENAMES.has(base)) return false
  if (base === '.env' || base.startsWith('.env.')) return true
  if (SENSITIVE_BASENAMES.has(base)) return true
  if (SENSITIVE_EXTENSIONS.some((ext) => base.endsWith(ext))) return true
  if (normalized.endsWith('.aws/credentials') || normalized === '.aws/credentials') return true
  if (normalized.endsWith('.docker/config.json') || normalized === '.docker/config.json')
    return true

  return false
}
