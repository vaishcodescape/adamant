import type {
  ProviderAccountIdentity,
  ProviderEffort,
  ProviderId,
  ProviderModel,
} from '@adamant/desktop-contract'

// Pure helpers for provider accounts: reading the CLIs' output and auth files, and the shape of a
// managed account's config folder. Nothing here touches the file system or spawns a process, so
// the parsing can be tested against captured output.

const EFFORT_ORDER: readonly ProviderEffort[] = ['low', 'medium', 'high', 'xhigh', 'max']
const ALL_EFFORTS: ProviderEffort[] = [...EFFORT_ORDER]

export const DEFAULT_MODEL_ID = 'default'

const DEFAULT_MODEL: Readonly<Record<ProviderId, ProviderModel>> = {
  openrouter: {
    id: 'default',
    label: 'Choose a model',
    description: 'Load the OpenRouter model catalog',
    efforts: [],
  },
  claude: {
    id: DEFAULT_MODEL_ID,
    label: 'Default',
    description: 'The model Claude Code is configured with',
    efforts: ALL_EFFORTS,
  },
  codex: {
    id: DEFAULT_MODEL_ID,
    label: 'Default',
    description: 'The model Codex is configured with',
    efforts: ['low', 'medium', 'high', 'xhigh'],
  },
  cursor: {
    id: DEFAULT_MODEL_ID,
    label: 'Default',
    description: 'The model Cursor is configured with',
    efforts: [],
  },
}

/**
 * Claude Code has no command that lists models, so these are the names its `--model` takes.
 * The unversioned aliases stay for the Agent picker. The heal picker keeps only the versioned ids.
 */
export const CLAUDE_MODELS: readonly ProviderModel[] = [
  DEFAULT_MODEL.claude,
  { id: 'opus', label: 'Opus', description: 'The newest Opus', efforts: ALL_EFFORTS },
  { id: 'sonnet', label: 'Sonnet', description: 'The newest Sonnet', efforts: ALL_EFFORTS },
  { id: 'haiku', label: 'Haiku', description: 'The newest Haiku', efforts: ALL_EFFORTS },
  { id: 'fable', label: 'Fable', description: 'The newest Fable', efforts: ALL_EFFORTS },
  {
    id: 'claude-opus-5-5',
    label: 'Opus 5.5',
    description: 'claude-opus-5-5',
    efforts: ALL_EFFORTS,
  },
  {
    id: 'claude-fable-5-5',
    label: 'Fable 5.5',
    description: 'claude-fable-5-5',
    efforts: ALL_EFFORTS,
  },
  {
    id: 'claude-sonnet-5-5',
    label: 'Sonnet 5.5',
    description: 'claude-sonnet-5-5',
    efforts: ALL_EFFORTS,
  },
  {
    id: 'claude-haiku-5-5',
    label: 'Haiku 5.5',
    description: 'claude-haiku-5-5',
    efforts: ALL_EFFORTS,
  },
]

/** What the picker offers when a CLI's own list cannot be read. */
export function fallbackModels(providerId: ProviderId): ProviderModel[] {
  return providerId === 'openrouter'
    ? []
    : providerId === 'claude'
      ? [...CLAUDE_MODELS]
      : [DEFAULT_MODEL[providerId]]
}

const MODEL_ID = /^[a-zA-Z0-9][a-zA-Z0-9._:/[\]=,-]{0,127}$/

function efforts(levels: readonly unknown[]): ProviderEffort[] {
  const known = new Set(levels.filter((level): level is string => typeof level === 'string'))
  return EFFORT_ORDER.filter((level) => known.has(level))
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null
}

function text(value: unknown, max = 200): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim().slice(0, max) : null
}

/**
 * Codex keeps the model list it fetched for its account in `models_cache.json`. Hidden models
 * are internal (review, reserve) and are left out, the way the CLI's own picker leaves them out.
 */
export function parseCodexModelCache(json: unknown): ProviderModel[] | null {
  const models = record(json)?.models
  if (!Array.isArray(models)) return null
  const listed: ProviderModel[] = []
  for (const entry of models.slice(0, 200)) {
    const model = record(entry)
    const id = text(model?.slug, 128)
    if (model === null || id === null || !MODEL_ID.test(id) || model.visibility !== 'list') continue
    const levels = Array.isArray(model.supported_reasoning_levels)
      ? model.supported_reasoning_levels.map((level) => record(level)?.effort)
      : []
    listed.push({
      id,
      label: text(model.display_name) ?? id,
      description: text(model.description) ?? id,
      efforts: efforts(levels),
    })
  }
  return [DEFAULT_MODEL.codex, ...listed]
}

const ACCOUNT_MODEL = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/

/** A Codex model a ChatGPT account accepts. The API default `gpt-6` is not one. */
function accountModel(value: string | null): string | undefined {
  if (value === null || value === 'gpt-6' || !ACCOUNT_MODEL.test(value)) return undefined
  return value
}

/** The top-level `model = "..."` in a Codex config.toml. Nested tables are left alone. */
export function codexConfigModel(toml: string): string | undefined {
  for (const line of toml.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#') || line.startsWith(' ') || line.startsWith('\t')) {
      continue
    }
    const model = accountModel(/^model\s*=\s*"([^"]+)"\s*$/.exec(trimmed)?.[1] ?? null)
    if (model) return model
  }
  return undefined
}

/**
 * The account default in a Codex models cache: the listed, API-supported model with the lowest
 * priority. That is the model the CLI offers first.
 */
export function codexDefaultModel(json: unknown): string | undefined {
  const models = record(json)?.models
  if (!Array.isArray(models)) return undefined
  const listed: { id: string; priority: number }[] = []
  for (const entry of models.slice(0, 200)) {
    const model = record(entry)
    const id = accountModel(text(model?.slug, 128))
    if (model === null || id === undefined || model.visibility !== 'list') continue
    if (model.supported_in_api === false) continue
    listed.push({ id, priority: typeof model.priority === 'number' ? model.priority : 1000 })
  }
  listed.sort((left, right) => left.priority - right.priority)
  return listed[0]?.id
}

// eslint-disable-next-line no-control-regex -- stripping them is the point
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g

export function stripAnsi(output: string): string {
  return output.replace(ANSI, '')
}

/**
 * `cursor-agent models` prints `id - Display name (current, default)` under an "Available models"
 * heading and ends with a tip. Effort is part of a parameterised id there, not a separate
 * setting, so Cursor models carry none.
 */
export function parseCursorModels(output: string): ProviderModel[] | null {
  const lines = stripAnsi(output).split(/\r?\n/)
  const start = lines.findIndex((line) => line.trim() === 'Available models')
  if (start < 0) return null
  const listed: ProviderModel[] = []
  for (const raw of lines.slice(start + 1, start + 400)) {
    const line = raw.trim()
    if (line.length === 0) continue
    if (line.startsWith('Tip:')) break
    const match =
      /^(\S+)(?:\s+-\s+(.+?))?(?:\s+\(((?:current|default)(?:,\s*(?:current|default))?)\))?$/.exec(
        line,
      )
    const id = match?.[1]
    if (id === undefined || !MODEL_ID.test(id) || id === DEFAULT_MODEL_ID) continue
    listed.push({ id, label: match?.[2]?.trim() || id, description: id, efforts: [] })
  }
  return [DEFAULT_MODEL.cursor, ...listed]
}

function decodeJwtPayload(token: string): Record<string, unknown> | null {
  const payload = token.split('.')[1]
  if (payload === undefined) return null
  try {
    return record(JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')))
  } catch {
    return null
  }
}

function titleCase(value: string): string {
  return value
    .split(/[\s_-]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')
}

/** Who a Codex home is signed in as, from `auth.json`. Tokens are read, never returned. */
export function codexIdentity(json: unknown): ProviderAccountIdentity | null {
  const auth = record(json)
  if (auth === null) return null
  const idToken = text(record(auth.tokens)?.id_token, 20_000)
  if (idToken !== null) {
    const claims = decodeJwtPayload(idToken)
    const openai = record(claims?.['https://api.openai.com/auth'])
    const plan = text(openai?.chatgpt_plan_type)
    return {
      email: text(claims?.email),
      plan: plan === null ? null : `ChatGPT ${titleCase(plan)}`,
      organization: null,
    }
  }
  if (text(auth.OPENAI_API_KEY, 500) !== null) {
    return { email: null, plan: 'OpenAI API key', organization: null }
  }
  return null
}

const CODEX_ACCOUNT = /^[A-Za-z0-9_-]{1,128}$/
const CLAUDE_SETUP_TOKEN = /^sk-ant-oat01-[A-Za-z0-9_-]{20,}$/

/**
 * The ChatGPT login Codex can run on, without the refresh token. Renewing that token from the
 * server would sign the CLI on this machine out. An API-key login and an expired token are skipped.
 */
export function codexSubscription(
  json: unknown,
  now = Date.now(),
): { readonly accessToken: string; readonly accountId: string } | null {
  const auth = record(json)
  if (auth === null || text(auth.auth_mode) !== 'chatgpt') return null
  const tokens = record(auth.tokens)
  const accessToken = text(tokens?.access_token, 16_384)
  const accountId = text(tokens?.account_id, 128)
  if (accessToken === null || accountId === null || !CODEX_ACCOUNT.test(accountId)) return null
  const exp = decodeJwtPayload(accessToken)?.exp
  if (typeof exp !== 'number' || exp * 1000 <= now) return null
  return { accessToken, accountId }
}

/**
 * A Claude Code setup token (`claude setup-token`), which the worker can send as a bearer.
 * A short-lived OAuth access token is left on this machine.
 */
export function claudeSetupToken(json: unknown, now = Date.now()): string | null {
  const root = record(json)
  const oauth = record(root?.claudeAiOauth) ?? record(root?.oauth)
  const token = text(oauth?.accessToken, 512)
  if (token === null || !CLAUDE_SETUP_TOKEN.test(token)) return null
  const expiresAt = oauth?.expiresAt
  if (typeof expiresAt === 'number' && expiresAt <= now) return null
  return token
}

/** `claude auth status --json`. */
export function claudeIdentity(json: unknown): {
  readonly signedIn: boolean
  readonly identity: ProviderAccountIdentity | null
} {
  const status = record(json)
  if (status === null || status.loggedIn !== true) return { signedIn: false, identity: null }
  const subscription = text(status.subscriptionType)
  const method = text(status.authMethod)
  return {
    signedIn: true,
    identity: {
      email: text(status.email),
      plan:
        subscription !== null
          ? `Claude ${titleCase(subscription)}`
          : method === 'console'
            ? 'Anthropic Console'
            : null,
      organization: text(status.orgName),
    },
  }
}

/** `cursor-agent status`. */
export function cursorIdentity(output: string): {
  readonly signedIn: boolean
  readonly identity: ProviderAccountIdentity | null
} {
  const clean = stripAnsi(output)
  if (/not logged in/i.test(clean) || !/logged in/i.test(clean)) {
    return { signedIn: false, identity: null }
  }
  const email = /Logged in as\s+([^\s]+@[^\s]+)/i.exec(clean)?.[1] ?? null
  return { signedIn: true, identity: { email, plan: null, organization: null } }
}

/** The first web address a sign-in command printed. */
export function signInUrl(output: string): string | null {
  const found = /https:\/\/[^\s"'<>]+/.exec(stripAnsi(output))?.[0]
  return found === undefined ? null : found.replace(/[).,]+$/, '')
}

/** Codex's device sign-in prints a one-time code such as `ABCD-12345`. */
export function deviceCode(output: string): string | null {
  return /\b([A-Z0-9]{4,}-[A-Z0-9]{4,})\b/.exec(stripAnsi(output))?.[1] ?? null
}

/** Claude Code falls back to asking for the code its sign-in page shows. */
export function asksForCode(output: string): boolean {
  return /paste (the )?(authorization )?code|enter (the )?(authorization )?code/i.test(
    stripAnsi(output),
  )
}

/**
 * What a managed account's folder links back to the user's own CLI folder, so skills, settings,
 * plugins and instructions are shared while the login stays separate. Credentials (Claude Code's
 * `.claude.json`, Codex's `auth.json`) are never in these lists.
 */
export const SHARED_ENTRIES: Readonly<Record<'claude' | 'codex', readonly string[]>> = {
  claude: [
    'CLAUDE.md',
    'agents',
    'commands',
    'hooks',
    'keybindings.json',
    'output-styles',
    'plugins',
    'projects',
    'rules',
    'settings.json',
    'skills',
    'statusline-command.sh',
    'themes',
    'workflows',
  ],
  codex: ['AGENTS.md', 'config.toml', 'prompts', 'rules', 'skills'],
}

/** Each provider's colour ring, so accounts are told apart at a glance. */
export const ACCENT_COLORS = [
  '#f97316',
  '#22c55e',
  '#3b82f6',
  '#a855f7',
  '#ec4899',
  '#14b8a6',
  '#eab308',
  '#ef4444',
] as const

export function profileLabel(value: unknown): string {
  if (typeof value !== 'string') throw new Error('An account name is required')
  const label = value.trim().replace(/\s+/g, ' ')
  if (label.length === 0) throw new Error('An account name is required')
  if (label.length > 60) throw new Error('Account names are at most 60 characters')
  return label
}

/** A Cursor API key: long, printable and without whitespace. */
export function apiKey(value: unknown): string {
  if (typeof value !== 'string') throw new Error('An API key is required')
  const key = value.trim()
  if (key.length < 16 || key.length > 512 || /\s/.test(key) || !/^[\x21-\x7e]+$/.test(key)) {
    throw new Error('That does not look like an API key')
  }
  return key
}

/** The code Claude Code's sign-in page shows. */
export function signInCode(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Paste the code from the sign-in page')
  const code = value.trim()
  if (code.length < 4 || code.length > 512 || /\s/.test(code)) {
    throw new Error('Paste the code from the sign-in page')
  }
  return code
}

/** The last line a failed command printed, bounded and without anything token-shaped. */
export function failureLine(output: string): string {
  const lines = stripAnsi(output)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  const last = lines.at(-1) ?? 'Sign-in did not finish'
  return last
    .replace(/(sk-[a-zA-Z0-9_-]{8,}|eyJ[a-zA-Z0-9_.-]{20,}|[a-f0-9]{32,})/g, '[redacted]')
    .slice(0, 300)
}
