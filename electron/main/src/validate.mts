// `import type`, not inline `type` names: an all-inline import still loads the
// module at runtime, and the tests run this file without a bundler.
import type {
  ApiRunDetail,
  ApiUser,
  AuditEvent,
  Repository,
  RunStatus,
  RunSummary,
  UserSettings,
} from '@adamant/shared'

/**
 * The API is ours, but a proxy, an older server or a bug can still answer with
 * something else. Main checks the shape before the renderer builds on it, so a
 * bad response is one clear error instead of a blank screen.
 */
export class BadResponseError extends Error {
  constructor(what: string) {
    super(`The API sent an unexpected ${what}. Is ADAMANT_API_URL pointing at the Adamant API?`)
  }
}

const RUN_STATUSES: readonly RunStatus[] = [
  'queued',
  'running',
  'report_only',
  'awaiting_hitl',
  'changes_requested',
  'publishing',
  'succeeded',
  'aborted',
  'failed',
]

type Json = Record<string, unknown>

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
const isString = (v: unknown): v is string => typeof v === 'string' && v.length > 0

function runSummary(v: unknown): RunSummary {
  if (
    !isObject(v) ||
    !isString(v.id) ||
    !isString(v.repositoryId) ||
    !isString(v.sourceSha) ||
    !isString(v.targetBranch) ||
    !RUN_STATUSES.includes(v.status as RunStatus) ||
    typeof v.version !== 'number' ||
    !isString(v.createdAt) ||
    !isString(v.updatedAt)
  ) {
    throw new BadResponseError('run')
  }
  return {
    id: v.id,
    repositoryId: v.repositoryId,
    sourceSha: v.sourceSha,
    targetBranch: v.targetBranch,
    status: v.status as RunStatus,
    version: v.version,
    createdAt: v.createdAt,
    updatedAt: v.updatedAt,
  }
}

function auditEvent(v: unknown): AuditEvent {
  if (!isObject(v) || !isString(v.id) || !isString(v.eventType) || !isString(v.createdAt)) {
    throw new BadResponseError('audit event')
  }
  return {
    id: v.id,
    runId: isString(v.runId) ? v.runId : null,
    eventType: v.eventType,
    payload: isObject(v.payload) ? v.payload : {},
    actorUserId: isString(v.actorUserId) ? v.actorUserId : null,
    createdAt: v.createdAt,
  }
}

export function runList(body: unknown): RunSummary[] {
  if (!isObject(body) || !Array.isArray(body.runs)) throw new BadResponseError('run list')
  return body.runs.map(runSummary)
}

export function runDetail(body: unknown): ApiRunDetail {
  if (!isObject(body) || !Array.isArray(body.auditEvents)) throw new BadResponseError('run detail')
  return { run: runSummary(body.run), auditEvents: body.auditEvents.map(auditEvent) }
}

export function createdRun(body: unknown): RunSummary {
  if (!isObject(body)) throw new BadResponseError('run')
  return runSummary(body.run)
}

export function repositoryList(body: unknown): Repository[] {
  if (!isObject(body) || !Array.isArray(body.repositories)) {
    throw new BadResponseError('repository list')
  }
  return body.repositories.map((r) => {
    if (!isObject(r) || !isString(r.id) || !isString(r.owner) || !isString(r.name)) {
      throw new BadResponseError('repository')
    }
    return {
      id: r.id,
      owner: r.owner,
      name: r.name,
      defaultBranch: isString(r.defaultBranch) ? r.defaultBranch : 'main',
    }
  })
}

export function user(body: unknown): ApiUser {
  const u = isObject(body) ? body.user : undefined
  if (!isObject(u) || !isString(u.id) || !isString(u.username)) throw new BadResponseError('user')
  return {
    id: u.id,
    username: u.username,
    email: isString(u.email) ? u.email : null,
    providers: Array.isArray(u.providers) ? u.providers.filter(isString) : [],
  }
}

export function settings(body: unknown): UserSettings {
  if (!isObject(body) || typeof body.autoMerge !== 'boolean') throw new BadResponseError('settings')
  return { autoMerge: body.autoMerge }
}

export interface CliLoginStart {
  loginId: string
  pollSecret: string
  beginPath: string
  userCode: string
}

export function cliLoginStart(body: unknown): CliLoginStart {
  if (
    !isObject(body) ||
    !isString(body.loginId) ||
    !isString(body.pollSecret) ||
    !isString(body.userCode) ||
    !isString(body.beginPath) ||
    !body.beginPath.startsWith('/auth/github/cli/begin?')
  ) {
    throw new BadResponseError('sign-in response')
  }
  return {
    loginId: body.loginId,
    pollSecret: body.pollSecret,
    beginPath: body.beginPath,
    userCode: body.userCode,
  }
}

/** The `error` string the API puts in a JSON failure, if it sent one. */
export function apiErrorMessage(body: unknown): string | null {
  if (!isObject(body) || !isString(body.error)) return null
  return body.error.slice(0, 300)
}

export function isPending(body: unknown): boolean {
  return isObject(body) && body.status === 'pending'
}

export function sessionToken(body: unknown): string | null {
  if (!isObject(body) || !isString(body.token)) return null
  // Same alphabet the API's auth middleware accepts.
  return /^[A-Za-z0-9_-]{1,512}$/.test(body.token) ? body.token : null
}
