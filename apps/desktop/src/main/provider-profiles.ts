// Provider accounts: the Terminal account Claude Code and Codex are signed in to on their own,
// plus managed accounts Adamant signs in separately. Cursor has no Terminal account: it runs on an
// API key set here, never on a `cursor-agent login` left on the machine. A managed Claude Code or Codex account is a config folder
// of its own (CLAUDE_CONFIG_DIR / CODEX_HOME) whose skills, settings and instructions link back
// to the user's folder; a managed Cursor account is an API key kept encrypted with safeStorage.
// Credentials never leave main: the renderer sees labels, identities and sign-in progress.
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { accessSync, constants, statSync } from 'node:fs'
import { lstat, mkdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, relative, isAbsolute } from 'node:path'
import { app, BrowserWindow, safeStorage } from 'electron'
import {
  IpcChannel,
  PROVIDER_IDS,
  type ProviderAccountIdentity,
  type ProviderId,
  type ProviderModelList,
  type ProviderProfile,
  type ProviderProfilePatch,
  type ProviderProfilesSnapshot,
  type ProviderSignIn,
} from '@adamant/desktop-contract'
import {
  ACCENT_COLORS,
  apiKey as requireApiKey,
  asksForCode,
  claudeIdentity,
  claudeSetupToken,
  codexIdentity,
  codexConfigModel,
  codexDefaultModel,
  codexSubscription,
  deviceCode,
  failureLine,
  fallbackModels,
  parseCodexModelCache,
  parseCursorModels,
  profileLabel,
  SHARED_ENTRIES,
  signInCode as requireSignInCode,
  signInUrl,
} from './provider-accounts.mjs'
import { detectProviders, isProviderBinary, providerSearchDirs } from './providers-detect.mjs'
import {
  removeClaudeToken,
  removeCodexLogin,
  removeCursorKey,
  saveClaudeToken,
  saveCodexLogin,
  saveCursorKey,
} from './api-client'
import { checkOpenRouterKey, openRouterModels } from '../../../../server/shared/openrouter.ts'
import { checkCursorKey } from '../../../../server/shared/cursor-key.ts'
import { launchPlan, type LaunchPlan } from '../../../../server/shared/process.ts'

interface ManagedRecord {
  id: string
  providerId: ProviderId
  label: string
  enabled: boolean
  accentColor: string
  createdAt: number
  signedIn: boolean | null
  identity: ProviderAccountIdentity | null
}

interface Document {
  version: 1
  profiles: ManagedRecord[]
  selected: Record<ProviderId, string | null>
}

interface Ambient {
  signedIn: boolean | null
  identity: ProviderAccountIdentity | null
  checkedAt: number
}

const EMPTY_SELECTION: Record<ProviderId, string | null> = {
  claude: null,
  codex: null,
  cursor: null,
  openrouter: null,
}
const SIGN_IN_TIMEOUT_MS = 10 * 60_000
const STATUS_TIMEOUT_MS = 20_000
const AMBIENT_STALE_MS = 60_000
const MODELS_STALE_MS = 5 * 60_000
const MAX_OUTPUT = 64_000

let document: Document | null = null
const ambient = new Map<ProviderId, Ambient>()
const signIns = new Map<string, { child: ChildProcessWithoutNullStreams; state: ProviderSignIn }>()
const failures = new Map<string, ProviderSignIn>()
const modelCache = new Map<string, { at: number; list: ProviderModelList }>()

function dataDir(): string {
  return app.getPath('userData')
}

function accountsRoot(): string {
  return join(dataDir(), 'provider-accounts')
}

function documentPath(): string {
  return join(dataDir(), 'provider-profiles.json')
}

function secretsPath(): string {
  return join(dataDir(), 'provider-secrets.json')
}

function profileDir(record: ManagedRecord): string {
  return join(accountsRoot(), record.providerId, record.id)
}

function isProviderId(value: unknown): value is ProviderId {
  return PROVIDER_IDS.some((id) => id === value)
}

function readRecord(value: unknown): ManagedRecord | null {
  if (typeof value !== 'object' || value === null) return null
  const entry = value as Record<string, unknown>
  if (typeof entry.id !== 'string' || !/^[a-f0-9-]{36}$/.test(entry.id)) return null
  if (!isProviderId(entry.providerId)) return null
  let label: string
  try {
    label = profileLabel(entry.label)
  } catch {
    return null
  }
  const identity =
    typeof entry.identity === 'object' && entry.identity !== null
      ? (entry.identity as ProviderAccountIdentity)
      : null
  return {
    id: entry.id,
    providerId: entry.providerId,
    label,
    enabled: entry.enabled !== false,
    accentColor:
      typeof entry.accentColor === 'string' && /^#[0-9a-f]{6}$/i.test(entry.accentColor)
        ? entry.accentColor
        : ACCENT_COLORS[0],
    createdAt: typeof entry.createdAt === 'number' ? entry.createdAt : Date.now(),
    signedIn: typeof entry.signedIn === 'boolean' ? entry.signedIn : null,
    identity,
  }
}

async function load(): Promise<Document> {
  if (document) return document
  let parsed: unknown
  try {
    parsed = JSON.parse(await readFile(documentPath(), 'utf8'))
  } catch {
    parsed = null
  }
  const raw =
    typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {}
  const profiles = Array.isArray(raw.profiles)
    ? raw.profiles.flatMap((entry) => readRecord(entry) ?? [])
    : []
  const selected = { ...EMPTY_SELECTION }
  const savedSelection =
    typeof raw.selected === 'object' && raw.selected !== null
      ? (raw.selected as Record<string, unknown>)
      : {}
  for (const id of PROVIDER_IDS) {
    const choice = savedSelection[id]
    if (typeof choice === 'string' && profiles.some((p) => p.id === choice && p.providerId === id))
      selected[id] = choice
  }
  document = { version: 1, profiles, selected }
  return document
}

async function save(): Promise<void> {
  if (!document) return
  const path = documentPath()
  await mkdir(dataDir(), { recursive: true })
  // Write then rename, so a crash mid-write leaves the previous file rather than half a file.
  await writeFile(`${path}.tmp`, JSON.stringify(document), { mode: 0o600 })
  await rename(`${path}.tmp`, path)
}

async function readSecrets(): Promise<Record<string, string>> {
  try {
    const parsed: unknown = JSON.parse(await readFile(secretsPath(), 'utf8'))
    if (typeof parsed !== 'object' || parsed === null) return {}
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string',
      ),
    )
  } catch {
    return {}
  }
}

async function writeSecrets(secrets: Record<string, string>): Promise<void> {
  const path = secretsPath()
  await mkdir(dataDir(), { recursive: true })
  await writeFile(`${path}.tmp`, JSON.stringify(secrets), { mode: 0o600 })
  await rename(`${path}.tmp`, path)
}

async function storedApiKey(profileId: string): Promise<string | null> {
  const sealed = (await readSecrets())[profileId]
  if (sealed === undefined || !safeStorage.isEncryptionAvailable()) return null
  try {
    return safeStorage.decryptString(Buffer.from(sealed, 'base64'))
  } catch {
    return null
  }
}

function isExecutable(path: string): boolean {
  return isProviderBinary(
    path,
    process.platform,
    (file) => statSync(file),
    (file) => accessSync(file, constants.X_OK),
  )
}

function searchDirs(): string[] {
  return providerSearchDirs(process.env, homedir(), process.platform)
}

function binary(providerId: ProviderId): string {
  const [found] = detectProviders([providerId], searchDirs(), process.platform, isExecutable)
  if (!found?.path)
    throw new Error(
      `The ${providerId === 'cursor' ? 'cursor-agent' : providerId} command was not found`,
    )
  return found.path
}

/** A Finder-launched app's PATH leaves out the directories the CLIs and their runtimes live in. */
function baseEnv(): NodeJS.ProcessEnv {
  const separator = process.platform === 'win32' ? ';' : ':'
  return { ...process.env, PATH: searchDirs().join(separator) }
}

function ambientHome(providerId: 'claude' | 'codex'): string {
  if (providerId === 'claude') return process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')
  return process.env.CODEX_HOME || join(homedir(), '.codex')
}

async function profileEnv(record: ManagedRecord | null): Promise<NodeJS.ProcessEnv> {
  const env = baseEnv()
  if (record?.providerId === 'openrouter') throw new Error('OpenRouter runs through its model API.')
  if (record === null) {
    // Only a key from these settings runs Cursor, not one the app happened to inherit.
    delete env.CURSOR_API_KEY
    return env
  }
  if (record.providerId === 'claude') return { ...env, CLAUDE_CONFIG_DIR: profileDir(record) }
  if (record.providerId === 'codex') return { ...env, CODEX_HOME: profileDir(record) }
  const key = await storedApiKey(record.id)
  // Without its key a Cursor account must not quietly fall back to the Terminal login.
  if (key === null) throw new Error(`${record.label} has no Cursor API key yet`)
  return { ...env, CURSOR_API_KEY: key }
}

function run(
  file: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  timeout = STATUS_TIMEOUT_MS,
): Promise<{ readonly code: number; readonly output: string; readonly inconclusive: boolean }> {
  return new Promise((resolve) => {
    // On Windows the CLI is often an npm shim, which cannot be started without its script.
    let plan: LaunchPlan
    try {
      plan = launchPlan(file, args)
    } catch {
      resolve({ code: 1, output: '', inconclusive: true })
      return
    }
    execFile(
      plan.command,
      [...plan.args],
      { env: { ...env, ...plan.env }, timeout, maxBuffer: 2_000_000, windowsHide: true },
      (error, stdout, stderr) => {
        const code = error === null ? 0 : typeof error.code === 'number' ? error.code : 1
        // A missing binary, a timeout or a kill says nothing about the login itself.
        const inconclusive =
          error !== null &&
          (typeof error.code === 'string' || error.killed === true || error.signal != null)
        resolve({ code, output: `${stdout}${stderr}`, inconclusive })
      },
    )
  })
}

/** Links the user's shared CLI files into a new account folder; the login stays separate. */
async function createOverlay(record: ManagedRecord): Promise<void> {
  const dir = profileDir(record)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  if (record.providerId === 'cursor' || record.providerId === 'openrouter') return
  const source = ambientHome(record.providerId)
  for (const entry of SHARED_ENTRIES[record.providerId]) {
    const from = join(source, entry)
    try {
      await lstat(from)
    } catch {
      continue
    }
    await symlink(from, join(dir, entry)).catch(() => undefined)
  }
}

async function readIdentity(
  providerId: ProviderId,
  record: ManagedRecord | null,
): Promise<{
  readonly signedIn: boolean | null
  readonly identity: ProviderAccountIdentity | null
}> {
  try {
    if (providerId === 'codex') {
      const home = record === null ? ambientHome('codex') : profileDir(record)
      let json: unknown = null
      try {
        json = JSON.parse(await readFile(join(home, 'auth.json'), 'utf8'))
      } catch (error) {
        // Only a missing file means signed out; an unreadable or half-written one is unknown.
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          return { signedIn: null, identity: null }
        }
      }
      const identity = codexIdentity(json)
      return { signedIn: identity !== null, identity }
    }
    if (providerId === 'openrouter') return { signedIn: record?.signedIn ?? false, identity: null }
    const env = await profileEnv(record)
    if (providerId === 'claude') {
      const status = await run(binary('claude'), ['auth', 'status', '--json'], env)
      if (status.inconclusive) return { signedIn: null, identity: null }
      try {
        return claudeIdentity(JSON.parse(status.output))
      } catch {
        return { signedIn: status.code === 0 ? null : false, identity: null }
      }
    }
    // `cursor-agent status` reports the machine's own login whatever key it is given.
    const key = env.CURSOR_API_KEY
    if (!key) return { signedIn: false, identity: null }
    const check = await checkCursorKey(key)
    return {
      signedIn: check.valid,
      identity: check.valid ? { email: check.email, plan: null, organization: null } : null,
    }
  } catch {
    return { signedIn: null, identity: null }
  }
}

function signInState(id: string): ProviderSignIn {
  return signIns.get(id)?.state ?? failures.get(id) ?? { state: 'idle' }
}

async function snapshot(): Promise<ProviderProfilesSnapshot> {
  const doc = await load()
  const profiles: ProviderProfile[] = []
  for (const providerId of PROVIDER_IDS) {
    const terminal = ambient.get(providerId)
    if (providerId !== 'cursor' && providerId !== 'openrouter')
      profiles.push({
        id: null,
        providerId,
        label: 'Terminal account',
        kind: 'ambient',
        auth: 'oauth',
        enabled: true,
        signedIn: terminal?.signedIn ?? null,
        identity: terminal?.identity ?? null,
        accentColor: '#71717a',
        signIn: { state: 'idle' },
      })
    for (const record of doc.profiles.filter((entry) => entry.providerId === providerId)) {
      profiles.push({
        id: record.id,
        providerId,
        label: record.label,
        kind: 'managed',
        auth: providerId === 'cursor' || providerId === 'openrouter' ? 'api-key' : 'oauth',
        enabled: record.enabled,
        signedIn: record.signedIn,
        identity: record.identity,
        accentColor: record.accentColor,
        signIn: signInState(record.id),
      })
    }
  }
  if (process.env.OPENROUTER_API_KEY?.trim() && openRouterRecord(doc) === null)
    profiles.push({
      id: null,
      providerId: 'openrouter',
      label: 'Environment key',
      kind: 'ambient',
      auth: 'api-key',
      enabled: true,
      signedIn: true,
      identity: null,
      accentColor: '#71717a',
      signIn: { state: 'idle' },
    })
  return {
    profiles,
    selected: {
      ...doc.selected,
      cursor: cursorRecord(doc)?.id ?? null,
      openrouter: openRouterRecord(doc)?.id ?? null,
    },
  }
}

/** The Cursor account runs use: the chosen one while it is usable, else the first that is. */
function cursorRecord(doc: Document): ManagedRecord | null {
  const usable = doc.profiles.filter(
    (entry) => entry.providerId === 'cursor' && entry.enabled && entry.signedIn !== false,
  )
  return usable.find((entry) => entry.id === doc.selected.cursor) ?? usable[0] ?? null
}

function openRouterRecord(doc: Document): ManagedRecord | null {
  const usable = doc.profiles.filter(
    (entry) => entry.providerId === 'openrouter' && entry.enabled && entry.signedIn === true,
  )
  return usable.find((entry) => entry.id === doc.selected.openrouter) ?? usable[0] ?? null
}

export async function openRouterKey(): Promise<string | null> {
  const record = openRouterRecord(await load())
  return record ? storedApiKey(record.id) : process.env.OPENROUTER_API_KEY?.trim() || null
}

let openRouterKeyListener: ((key: string | null) => void) | null = null
export function onOpenRouterKeyChange(listener: (key: string | null) => void): void {
  openRouterKeyListener = listener
  void openRouterKey()
    .then(listener)
    .catch(() => listener(null))
}

let cursorKeyListener: ((key: string | null) => void) | null = null
/** The key last handed out; undefined until the first sync, or after one that failed. */
let syncedCursorKey: string | null | undefined

/**
 * Hands the key of the Cursor account in use to the local host, for agent runs, and to the API,
 * for the heals the worker runs. Only a change is sent. At startup an empty answer is not: a key
 * another computer saved stays until an account here is removed or switched off.
 */
async function syncCursorKey(startup = false): Promise<void> {
  const record = cursorRecord(await load())
  const key = record === null ? null : await storedApiKey(record.id)
  if (key === syncedCursorKey) return
  const first = syncedCursorKey === undefined
  syncedCursorKey = key
  cursorKeyListener?.(key)
  if (key === null && (startup || first)) return
  try {
    if (key === null) await removeCursorKey()
    else await saveCursorKey(key)
  } catch (error) {
    // Signed out or offline: tried again on the next change or refresh.
    syncedCursorKey = undefined
    console.error(
      'The Cursor key did not reach the Adamant API',
      error instanceof Error ? error.message : error,
    )
  }
}

/** Called with the Cursor key in use now and on every change; null when there is none. */
export function onCursorKeyChange(listener: (key: string | null) => void): void {
  cursorKeyListener = listener
  void syncCursorKey(true)
}

/** What was last sent for each subscription. Undefined until the first sync, or after one that failed. */
let syncedCodex: string | null | undefined
let syncedClaude: string | null | undefined

/**
 * The folder whose login the worker should use: the selected account when one is chosen and
 * enabled, otherwise the Terminal login. A chosen account that is off is not replaced by the
 * Terminal login.
 */
async function subscriptionDir(provider: 'claude' | 'codex'): Promise<string | null> {
  const doc = await load()
  const selected = doc.selected[provider]
  if (selected !== null) {
    const record = doc.profiles.find(
      (entry) => entry.id === selected && entry.providerId === provider && entry.enabled,
    )
    return record ? profileDir(record) : null
  }
  return ambientHome(provider)
}

/**
 * The model the Codex CLI on this machine would use, so the worker can ask ChatGPT for that
 * instead of the API name `gpt-6`. A missing file just means the worker picks the account default.
 */
async function codexAccountModel(dir: string): Promise<string | undefined> {
  try {
    const toml = await readFile(join(dir, 'config.toml'), 'utf8')
    if (toml.length <= 1_000_000) {
      const model = codexConfigModel(toml)
      if (model) return model
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return undefined
  }
  try {
    const raw = await readFile(join(dir, 'models_cache.json'), 'utf8')
    if (raw.length > 2_000_000) return undefined
    return codexDefaultModel(JSON.parse(raw) as unknown)
  } catch {
    return undefined
  }
}

/** A login to send, null when this machine is signed out, or `unknown` when the file cannot be trusted. */
async function subscriptionFingerprint(
  provider: 'claude' | 'codex',
): Promise<string | null | 'unknown'> {
  const dir = await subscriptionDir(provider)
  if (dir === null) return null
  const file = join(dir, provider === 'codex' ? 'auth.json' : '.credentials.json')
  let json: unknown
  try {
    json = JSON.parse(await readFile(file, 'utf8'))
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? null : 'unknown'
  }
  if (provider === 'codex') {
    const login = codexSubscription(json)
    if (login === null) return 'unknown'
    const model = await codexAccountModel(dir)
    return JSON.stringify(model === undefined ? login : { ...login, model })
  }
  return claudeSetupToken(json) ?? 'unknown'
}

/**
 * Sends the Codex and Claude subscriptions on this machine to the API, sealed there, so a heal
 * on the worker can use them. A refresh token is never read out. The first empty answer at
 * startup does not delete a login another computer saved.
 */
async function syncSubscriptions(startup = false): Promise<void> {
  await Promise.all([syncOneSubscription('codex', startup), syncOneSubscription('claude', startup)])
}

async function syncOneSubscription(provider: 'claude' | 'codex', startup: boolean): Promise<void> {
  const fingerprint = await subscriptionFingerprint(provider)
  if (fingerprint === 'unknown') return
  const previous = provider === 'codex' ? syncedCodex : syncedClaude
  if (fingerprint === previous) return
  const first = previous === undefined
  if (provider === 'codex') syncedCodex = fingerprint
  else syncedClaude = fingerprint
  if (fingerprint === null && (startup || first)) return
  try {
    if (provider === 'codex') {
      if (fingerprint === null) await removeCodexLogin()
      else {
        const login = JSON.parse(fingerprint) as {
          accessToken: string
          accountId: string
          model?: string
        }
        await saveCodexLogin(login)
      }
    } else if (fingerprint === null) await removeClaudeToken()
    else await saveClaudeToken(fingerprint)
  } catch (error) {
    if (provider === 'codex') syncedCodex = undefined
    else syncedClaude = undefined
    console.error(
      `The ${provider} login did not reach the Adamant API`,
      error instanceof Error ? error.message : error,
    )
  }
}

/** Reads the Codex and Claude logins once at launch and sends a change from then on. */
export function startSubscriptionSync(): void {
  void syncSubscriptions(true)
}

async function broadcast(): Promise<ProviderProfilesSnapshot> {
  openRouterKeyListener?.(await openRouterKey())
  void syncCursorKey()
  void syncSubscriptions()
  const next = await snapshot()
  for (const window of BrowserWindow.getAllWindows()) {
    window.webContents.send(IpcChannel.ProviderProfilesChanged, next)
  }
  return next
}

let refreshing: Promise<void> | null = null
/** Re-reads the Terminal accounts when they are stale, then tells the windows. */
function refreshAmbient(): void {
  if (refreshing) return
  const stale = PROVIDER_IDS.filter(
    (id) =>
      id !== 'cursor' &&
      id !== 'openrouter' &&
      (ambient.get(id)?.checkedAt ?? 0) < Date.now() - AMBIENT_STALE_MS,
  )
  if (stale.length === 0) return
  refreshing = (async () => {
    await Promise.all(
      stale.map(async (providerId) => {
        const read = await readIdentity(providerId, null)
        ambient.set(providerId, { ...read, checkedAt: Date.now() })
      }),
    )
    await broadcast()
  })().finally(() => {
    refreshing = null
  })
}

async function findRecord(profileId: unknown): Promise<ManagedRecord> {
  if (typeof profileId !== 'string') throw new Error('Unknown account')
  const record = (await load()).profiles.find((entry) => entry.id === profileId)
  if (!record) throw new Error('That account no longer exists')
  return record
}

async function finishSignIn(record: ManagedRecord, code: number, output: string): Promise<void> {
  signIns.delete(record.id)
  const read = await readIdentity(record.providerId, record)
  if (code === 0 && read.signedIn !== false) {
    failures.delete(record.id)
    record.signedIn = read.signedIn ?? true
    record.identity = read.identity
    record.enabled = true
  } else {
    failures.set(record.id, { state: 'failed', message: failureLine(output) })
    record.signedIn = read.signedIn
  }
  modelCache.delete(`${record.providerId}:${record.id}`)
  await save()
  await broadcast()
}

async function startSignIn(record: ManagedRecord): Promise<void> {
  if (record.providerId === 'cursor' || record.providerId === 'openrouter')
    throw new Error('This provider uses an API key')
  signIns.get(record.id)?.child.kill()
  failures.delete(record.id)
  await createOverlay(record)
  const args = record.providerId === 'claude' ? ['auth', 'login'] : ['login', '--device-auth']
  const plan = launchPlan(binary(record.providerId), args)
  const child = spawn(plan.command, [...plan.args], {
    env: { ...(await profileEnv(record)), ...plan.env },
    stdio: 'pipe',
    windowsHide: true,
  })
  let output = ''
  const state: Extract<ProviderSignIn, { state: 'waiting' }> = {
    state: 'waiting',
    url: null,
    code: null,
    acceptsCode: false,
    startedAt: Date.now(),
  }
  signIns.set(record.id, { child, state })
  const timer = setTimeout(() => child.kill(), SIGN_IN_TIMEOUT_MS)
  const onOutput = (chunk: Buffer): void => {
    output = (output + chunk.toString('utf8')).slice(-MAX_OUTPUT)
    const url = signInUrl(output)
    const code = record.providerId === 'codex' ? deviceCode(output) : null
    const accepts = record.providerId === 'claude' && asksForCode(output)
    if (url !== state.url || code !== state.code || accepts !== state.acceptsCode) {
      state.url = url
      state.code = code
      state.acceptsCode = accepts
      void broadcast()
    }
  }
  child.stdout.on('data', onOutput)
  child.stderr.on('data', onOutput)
  child.on('error', (error) => {
    output += `\n${error.message}`
  })
  child.on('close', (code) => {
    clearTimeout(timer)
    if (signIns.get(record.id)?.child !== child) return
    void finishSignIn(record, code ?? 1, output)
  })
}

export async function listProviderProfiles(): Promise<ProviderProfilesSnapshot> {
  refreshAmbient()
  void syncCursorKey()
  void syncSubscriptions()
  return snapshot()
}

export async function addProviderProfile(
  providerId: unknown,
  label: unknown,
): Promise<ProviderProfilesSnapshot> {
  if (!isProviderId(providerId)) throw new Error('Unknown provider')
  const doc = await load()
  const used = doc.profiles.filter((entry) => entry.providerId === providerId).length
  if (used >= 12) throw new Error('A provider can have at most 12 accounts')
  const record: ManagedRecord = {
    id: randomUUID(),
    providerId,
    label: profileLabel(label),
    // Off until it is signed in, so a half-added account is never chosen for a prompt.
    enabled: false,
    accentColor: ACCENT_COLORS[used % ACCENT_COLORS.length] ?? ACCENT_COLORS[0],
    createdAt: Date.now(),
    signedIn: false,
    identity: null,
  }
  doc.profiles.push(record)
  await save()
  await createOverlay(record)
  if (providerId !== 'cursor' && providerId !== 'openrouter') await startSignIn(record)
  return broadcast()
}

export async function signInProviderProfile(profileId: unknown): Promise<ProviderProfilesSnapshot> {
  await startSignIn(await findRecord(profileId))
  return broadcast()
}

export async function submitProviderSignInCode(
  profileId: unknown,
  code: unknown,
): Promise<ProviderProfilesSnapshot> {
  const record = await findRecord(profileId)
  const session = signIns.get(record.id)
  if (!session) throw new Error('That sign-in is no longer waiting')
  session.child.stdin.write(`${requireSignInCode(code)}\n`)
  return broadcast()
}

export async function cancelProviderSignIn(profileId: unknown): Promise<ProviderProfilesSnapshot> {
  const record = await findRecord(profileId)
  const session = signIns.get(record.id)
  signIns.delete(record.id)
  session?.child.kill()
  return broadcast()
}

export async function setProviderApiKey(
  profileId: unknown,
  key: unknown,
): Promise<ProviderProfilesSnapshot> {
  const record = await findRecord(profileId)
  if (record.providerId === 'openrouter') {
    const value = requireApiKey(key)
    if (!safeStorage.isEncryptionAvailable())
      throw new Error('This computer cannot encrypt the key, so it was not saved')
    try {
      await checkOpenRouterKey(value)
    } catch {
      throw new Error(
        'OpenRouter could not validate that key. Check the key and your connection, then try again.',
      )
    }
    const secrets = await readSecrets()
    secrets[record.id] = safeStorage.encryptString(value).toString('base64')
    await writeSecrets(secrets)
    record.signedIn = true
    record.enabled = true
    record.identity = null
    const doc = await load()
    doc.selected.openrouter = record.id
    modelCache.delete('openrouter:' + record.id)
    await save()
    return broadcast()
  }
  if (record.providerId !== 'cursor') throw new Error('This account does not use an API key')
  const value = requireApiKey(key)
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('This computer cannot encrypt the key, so it was not saved')
  }
  // Checked with Cursor before it is kept, so a mistyped key never becomes an account.
  let check: Awaited<ReturnType<typeof checkCursorKey>>
  try {
    check = await checkCursorKey(value)
  } catch {
    throw new Error('Cursor could not be reached to check the key. Try again.')
  }
  if (!check.valid) throw new Error('Cursor did not accept that API key')
  const read = { identity: { email: check.email, plan: null, organization: null } }
  const secrets = await readSecrets()
  secrets[record.id] = safeStorage.encryptString(value).toString('base64')
  await writeSecrets(secrets)
  record.signedIn = true
  record.identity = read.identity
  record.enabled = true
  failures.delete(record.id)
  modelCache.delete(`cursor:${record.id}`)
  await save()
  return broadcast()
}

export async function updateProviderProfile(
  profileId: unknown,
  patch: unknown,
): Promise<ProviderProfilesSnapshot> {
  const record = await findRecord(profileId)
  if (typeof patch !== 'object' || patch === null) throw new Error('Nothing to change')
  const { label, enabled } = patch as ProviderProfilePatch
  if (label !== undefined) record.label = profileLabel(label)
  if (enabled !== undefined) {
    if (typeof enabled !== 'boolean') throw new Error('enabled must be true or false')
    record.enabled = enabled
    const doc = await load()
    if (!enabled && doc.selected[record.providerId] === record.id)
      doc.selected[record.providerId] = null
  }
  await save()
  return broadcast()
}

/** Drops provider keys, usage readings, and managed account folders kept on this computer. */
export async function forgetLocalLlmData(): Promise<void> {
  for (const signIn of signIns.values()) signIn.child.kill()
  signIns.clear()
  failures.clear()
  modelCache.clear()
  ambient.clear()
  const doc = await load()
  doc.profiles = []
  doc.selected = { ...EMPTY_SELECTION }
  await save()
  await writeSecrets({})
  await rm(accountsRoot(), { recursive: true, force: true })
  // Same file `usageLedgerPath` writes. Imported from here it would cycle through the usage reader.
  await rm(join(dataDir(), 'provider-usage.jsonl'), { force: true })
  broadcast()
}

export async function removeProviderProfile(profileId: unknown): Promise<ProviderProfilesSnapshot> {
  const record = await findRecord(profileId)
  const doc = await load()
  signIns.get(record.id)?.child.kill()
  signIns.delete(record.id)
  failures.delete(record.id)
  doc.profiles = doc.profiles.filter((entry) => entry.id !== record.id)
  if (doc.selected[record.providerId] === record.id) doc.selected[record.providerId] = null
  await save()
  const secrets = await readSecrets()
  if (record.id in secrets) {
    delete secrets[record.id]
    await writeSecrets(secrets)
  }
  // Only ever a folder Adamant made under its own accounts root. Removing the folder unlinks the
  // shared entries; what they point at in the user's own CLI folder is untouched.
  const dir = profileDir(record)
  const inside = relative(accountsRoot(), dir)
  if (inside.length > 0 && !inside.startsWith('..') && !isAbsolute(inside)) {
    await rm(dir, { recursive: true, force: true })
  }
  modelCache.delete(`${record.providerId}:${record.id}`)
  return broadcast()
}

export async function selectProviderProfile(
  providerId: unknown,
  profileId: unknown,
): Promise<ProviderProfilesSnapshot> {
  if (!isProviderId(providerId)) throw new Error('Unknown provider')
  const doc = await load()
  if (profileId === null) {
    if (
      providerId === 'cursor' ||
      (providerId === 'openrouter' && !process.env.OPENROUTER_API_KEY?.trim())
    )
      throw new Error('Add an API key account first')
    doc.selected[providerId] = null
  } else {
    const record = await findRecord(profileId)
    if (record.providerId !== providerId)
      throw new Error('That account belongs to another provider')
    if (!record.enabled) throw new Error(`${record.label} is turned off`)
    doc.selected[providerId] = record.id
  }
  await save()
  return broadcast()
}

async function readCodexModels(record: ManagedRecord | null): Promise<ProviderModelList> {
  const homes =
    record === null ? [ambientHome('codex')] : [profileDir(record), ambientHome('codex')]
  for (const home of homes) {
    try {
      const models = parseCodexModelCache(
        JSON.parse(await readFile(join(home, 'models_cache.json'), 'utf8')),
      )
      if (models !== null)
        return { providerId: 'codex', profileId: record?.id ?? null, models, error: null }
    } catch {
      // A new account has no cache until Codex has run once; the Terminal account's list is the
      // same catalogue.
    }
  }
  return {
    providerId: 'codex',
    profileId: record?.id ?? null,
    models: fallbackModels('codex'),
    error: 'Run Codex once to load its model list.',
  }
}

async function readCursorModels(record: ManagedRecord | null): Promise<ProviderModelList> {
  const profileId = record?.id ?? null
  if (record === null) {
    return {
      providerId: 'cursor',
      profileId,
      models: fallbackModels('cursor'),
      error: 'Add a Cursor API key in Settings › Providers to load its models.',
    }
  }
  try {
    const result = await run(binary('cursor'), ['models'], await profileEnv(record))
    const models = parseCursorModels(result.output)
    if (models !== null && models.length > 1)
      return { providerId: 'cursor', profileId, models, error: null }
    return {
      providerId: 'cursor',
      profileId,
      models: fallbackModels('cursor'),
      error: /authentication required|not logged in/i.test(result.output)
        ? 'Cursor did not accept this account’s API key.'
        : failureLine(result.output),
    }
  } catch (cause) {
    return {
      providerId: 'cursor',
      profileId,
      models: fallbackModels('cursor'),
      error: cause instanceof Error ? cause.message : 'Cursor models could not be read',
    }
  }
}

export async function listProviderModels(
  providerId: unknown,
  profileId: unknown,
): Promise<ProviderModelList> {
  if (!isProviderId(providerId)) throw new Error('Unknown provider')
  const record =
    profileId !== null
      ? await findRecord(profileId)
      : providerId === 'openrouter'
        ? openRouterRecord(await load())
        : providerId === 'cursor'
          ? cursorRecord(await load())
          : null
  if (record !== null && record.providerId !== providerId) {
    throw new Error('That account belongs to another provider')
  }
  const key = `${providerId}:${record?.id ?? 'terminal'}`
  const cached = modelCache.get(key)
  if (cached && cached.at > Date.now() - MODELS_STALE_MS) return cached.list
  if (providerId === 'openrouter') {
    const credential = record ? await storedApiKey(record.id) : await openRouterKey()
    if (!credential)
      return {
        providerId,
        profileId: null,
        models: [],
        error: 'Add an OpenRouter API key in Settings › Providers.',
      }
    try {
      const list: ProviderModelList = {
        providerId,
        profileId: record?.id ?? null,
        models: await openRouterModels(credential),
        error: null,
      }
      modelCache.set(key, { at: Date.now(), list })
      return list
    } catch {
      return {
        providerId,
        profileId: record?.id ?? null,
        models: [],
        error: 'OpenRouter models could not be loaded. Check your connection and API key.',
      }
    }
  }
  const list: ProviderModelList =
    providerId === 'claude'
      ? { providerId, profileId: record?.id ?? null, models: fallbackModels('claude'), error: null }
      : providerId === 'codex'
        ? await readCodexModels(record)
        : await readCursorModels(record)
  modelCache.set(key, { at: Date.now(), list })
  return list
}

/** Sign-ins are child processes; none may outlive the app. */
export function stopProviderSignIns(): void {
  for (const session of signIns.values()) session.child.kill()
  signIns.clear()
}
