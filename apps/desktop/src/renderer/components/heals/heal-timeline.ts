// The pure half of the heal view: a run's audit events grouped into the pipeline's stages, where
// each stage stands, and the sentences the transcript prints. No React and no DOM, so node:test
// loads it as it is.

import { publicMessage, scrubEndpoints } from '@adamant/contract/errors'
import { type AuditEvent, type RunStatus } from '@adamant/desktop-contract'
import { HEAL_STAGES, HEAL_STAGE_VERBS, healTone } from '@/components/heals/heal-status'

/**
 * Where a stage stands. `skipped` is a stage the run went past without recording anything (the
 * repair path goes from Retrieve straight to Patch): it is not drawn as done, because nothing
 * says it ran.
 */
export type HealStageState = 'done' | 'running' | 'review' | 'failed' | 'waiting' | 'skipped'

/** What an event says about its stage: it began, it finished, it failed, or it is a remark. */
export type HealEventPhase = 'start' | 'done' | 'fail' | 'note'

export type HealLineTone = 'default' | 'success' | 'attention' | 'destructive'

export interface HealTimelineRow {
  readonly id: string
  readonly eventType: string
  readonly summary: string
  readonly at: string
  /** The time the worker measured for this step, when the event carries one. */
  readonly durationMs: number | null
  readonly phase: HealEventPhase
  readonly tone: HealLineTone
}

export interface HealTimelineGroup {
  /** `{stage}-{nth visit}`: stable while events are appended, so a scroll target survives a refetch. */
  readonly key: string
  readonly stage: number
  readonly title: string
  /** The repair attempt the group belongs to, when its events name one. */
  readonly attempt: number | null
  readonly state: Exclude<HealStageState, 'skipped'>
  readonly durationMs: number | null
  /** Null for the group of a stage that is starting and has recorded nothing yet. */
  readonly startedAt: string | null
  readonly rows: ReadonlyArray<HealTimelineRow>
}

export interface HealStageSummary {
  readonly stage: number
  readonly title: string
  readonly state: HealStageState
  readonly durationMs: number | null
  /** The newest transcript group of this stage; null when the stage never ran. */
  readonly groupKey: string | null
}

export interface HealWorkingLine {
  readonly verb: string
  /** The group the line closes; null when the pipeline is between stages. */
  readonly groupKey: string | null
  readonly since: string | null
}

export interface HealClosingLine {
  readonly text: string
  readonly tone: HealLineTone
}

export interface HealTimeline {
  readonly groups: ReadonlyArray<HealTimelineGroup>
  /** One entry per pipeline stage, in order. */
  readonly stages: ReadonlyArray<HealStageSummary>
  /** How many repair attempts the run has made so far, at least 1. */
  readonly attempts: number
  /** Set while the pipeline is moving. */
  readonly working: HealWorkingLine | null
  /** Set once the pipeline has stopped, for good or for a review. */
  readonly closing: HealClosingLine | null
}

interface EventKind {
  /** Null for an event that belongs to whichever stage the run is in when it arrives. */
  readonly stage: number | null
  readonly phase: HealEventPhase
}

// A Map, not an object: `eventType` is whatever the API sends, and `constructor` is a string.
const EVENT_KINDS: ReadonlyMap<string, EventKind> = new Map<string, EventKind>([
  ['run.queued', { stage: 0, phase: 'start' }],
  ['run.started', { stage: 0, phase: 'start' }],
  ['run.retrieved', { stage: 0, phase: 'done' }],
  ['run.diagnosing', { stage: 1, phase: 'start' }],
  ['run.diagnosed', { stage: 1, phase: 'done' }],
  ['run.planning', { stage: 2, phase: 'start' }],
  ['run.planned', { stage: 2, phase: 'note' }],
  ['run.plan_updated', { stage: 2, phase: 'note' }],
  ['run.investigated', { stage: 2, phase: 'note' }],
  ['run.agent_tried', { stage: 2, phase: 'note' }],
  ['run.provider_limited', { stage: 2, phase: 'note' }],
  ['run.provider_skipped', { stage: 2, phase: 'note' }],
  ['run.provider_switched', { stage: 2, phase: 'note' }],
  ['run.provider_unavailable', { stage: 2, phase: 'note' }],
  ['run.patching', { stage: 2, phase: 'start' }],
  ['run.patched', { stage: 2, phase: 'done' }],
  ['run.sandboxing', { stage: 3, phase: 'start' }],
  ['run.sandboxed', { stage: 3, phase: 'done' }],
  ['run.publishing', { stage: 4, phase: 'start' }],
  ['run.pr_opened', { stage: 4, phase: 'done' }],
  ['run.publish_failed', { stage: 4, phase: 'fail' }],
  ['run.awaiting_review', { stage: 5, phase: 'start' }],
  ['run.merged', { stage: 5, phase: 'done' }],
  ['run.merge_failed', { stage: 5, phase: 'fail' }],
  ['run.deploy_recovered', { stage: 5, phase: 'done' }],
  ['run.deploy_failed', { stage: 5, phase: 'fail' }],
  ['run.attempt_failed', { stage: null, phase: 'fail' }],
  ['run.limited', { stage: null, phase: 'note' }],
  ['run.no_failure', { stage: null, phase: 'note' }],
  ['run.not_reproduced', { stage: null, phase: 'note' }],
  ['run.unfixable_failure', { stage: null, phase: 'fail' }],
  ['run.gave_up', { stage: null, phase: 'fail' }],
  ['run.resumed', { stage: null, phase: 'note' }],
  ['run.escalated', { stage: 5, phase: 'start' }],
  ['run.stopped', { stage: null, phase: 'fail' }],
  ['run.hitl_approved', { stage: 5, phase: 'done' }],
  ['run.hitl_feedback', { stage: 5, phase: 'note' }],
  ['run.hitl_aborted', { stage: null, phase: 'fail' }],
  ['run.sandbox_unavailable', { stage: 3, phase: 'note' }],
  ['run.aborted', { stage: null, phase: 'fail' }],
  ['run.failed', { stage: null, phase: 'fail' }],
])

/** The worker's `payload.stage` names; planning is part of writing the patch. */
const STAGE_BY_NAME: ReadonlyMap<string, number> = new Map([
  ['retrieve', 0],
  ['diagnose', 1],
  ['plan', 2],
  ['patch', 2],
  ['sandbox', 3],
  ['publish', 4],
  ['merge', 5],
])

const LAST_STAGE = HEAL_STAGES.length - 1
const GENERIC_PAYLOAD_FIELDS = 3
const GENERIC_VALUE_LENGTH = 80

function textOf(payload: Record<string, unknown>, key: string): string | null {
  const value = payload[key]
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed === '' ? null : trimmed
}

function numberOf(payload: Record<string, unknown>, key: string): number | null {
  const value = payload[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function listOf(payload: Record<string, unknown>, key: string): ReadonlyArray<unknown> | null {
  const value = payload[key]
  return Array.isArray(value) ? value : null
}

function plural(count: number, noun: string): string {
  return `${String(count)} ${noun}${count === 1 ? '' : 's'}`
}

/** Old audit records predate the worker's public-error boundary; format them on read too. */
export function describeHealReason(reason: string): string {
  const safe = publicMessage(reason, 'The heal stopped on an internal error.', { paths: true })
  // Only a stored provider limit, not sandbox output that quotes one. The rewrite does not
  // mean a retry is scheduled now.
  if (/^(?:429\s+)?(?:the\s+)?usage limit has been reached\.?$/i.test(safe)) {
    return 'The coding provider reached its usage limit. Check provider usage before retrying.'
  }
  return safe
}

function withReason(lead: string, reason: string | null): string {
  return reason === null ? lead : `${lead}: ${describeHealReason(reason)}`
}

function timeOf(iso: string): number {
  return Date.parse(iso)
}

function sandboxWords(verdict: string | null): string {
  switch (verdict) {
    case 'pass':
      return 'Checks passed'
    case 'fail':
      return 'Checks still fail'
    case 'timeout':
      return 'Sandbox timed out'
    case 'error':
      return 'Sandbox errored'
    case null:
      return 'Sandbox finished'
    default:
      return `Sandbox finished: ${verdict}`
  }
}

function gaveUpWords(payload: Record<string, unknown>): string {
  const attempts = numberOf(payload, 'attempts')
  const lead = attempts === null ? 'Gave up' : `Gave up after ${plural(attempts, 'attempt')}`
  return withReason(lead, textOf(payload, 'lastFailure') ?? textOf(payload, 'reason'))
}

/** `model.call` reads "Model call", with up to three of its plain payload fields after it. */
function genericWords(event: AuditEvent): string {
  const bare = event.eventType.replace(/^run[.:]/, '').replace(/[._:]+/g, ' ')
  const label = bare === '' ? 'Event' : bare.charAt(0).toUpperCase() + bare.slice(1)
  const fields: string[] = []
  for (const [key, value] of Object.entries(event.payload)) {
    if (fields.length === GENERIC_PAYLOAD_FIELDS) break
    if (key === 'stage') continue
    if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
      continue
    }
    // Scrub before truncation, otherwise an address can become an unrecognizable fragment.
    const shown = scrubEndpoints(String(value), { paths: true })
    fields.push(
      `${key} ${shown.length > GENERIC_VALUE_LENGTH ? `${shown.slice(0, GENERIC_VALUE_LENGTH)}…` : shown}`,
    )
  }
  return fields.length === 0 ? label : `${label}: ${fields.join(', ')}`
}

/** One sentence for an audit event, from its type and what its payload holds. */
export function describeHealEvent(event: AuditEvent): string {
  return scrubEndpoints(describeEvent(event), { paths: true })
}

function describeEvent(event: AuditEvent): string {
  const payload = event.payload
  const pr = numberOf(payload, 'prNumber')
  switch (event.eventType) {
    case 'run.queued': {
      const sha = textOf(payload, 'sourceSha')
      return sha === null ? 'Queued' : `Queued for ${sha.slice(0, 7)}`
    }
    case 'run.started':
      return payload.retry === true ? 'Worker picked the run up again' : 'Worker picked up the run'
    case 'run.retrieved': {
      const sources = listOf(payload, 'sources')
      const tests = listOf(payload, 'failingTests')
      const parts = [
        sources === null ? null : `${plural(sources.length, 'source file')} gathered`,
        tests === null ? null : plural(tests.length, 'failing test'),
      ].filter((part) => part !== null)
      return parts.length === 0 ? 'Relevant code gathered' : parts.join(', ')
    }
    case 'run.diagnosing':
      return 'Reproducing the failure'
    case 'run.diagnosed':
      return 'Failure reproduced'
    case 'run.investigated':
      return 'Investigation finished'
    case 'run.planning':
      return 'Planning a fix'
    case 'run.planned':
      return 'Fix planned'
    case 'run.plan_updated': {
      const todos = listOf(payload, 'todos')
      return todos === null ? 'Plan updated' : `Plan updated: ${plural(todos.length, 'step')}`
    }
    case 'run.patching':
      return 'Writing the patch'
    case 'run.patched': {
      const hash = textOf(payload, 'candidateHash')
      return hash === null ? 'Patch written' : `Patch written, candidate ${hash.slice(0, 8)}`
    }
    case 'run.agent_tried': {
      const attempt = numberOf(payload, 'try')
      const lead = attempt === null ? 'Tried a diff' : `Try ${String(attempt)}`
      return withReason(lead, textOf(payload, 'verdict'))
    }
    case 'run.sandboxing':
      return 'Running the checks in the sandbox'
    case 'run.sandboxed':
      return sandboxWords(textOf(payload, 'verdict'))
    case 'run.attempt_failed': {
      const attempt = numberOf(payload, 'attempt')
      const lead = attempt === null ? 'Attempt failed' : `Attempt ${String(attempt)} failed`
      return withReason(lead, textOf(payload, 'reason'))
    }
    case 'run.provider_limited': {
      const provider = providerName(payload, 'provider')
      const until = textOf(payload, 'limitedUntil')
      return payload.quota === true
        ? `${provider} has no quota left on this account`
        : `${provider} hit its usage limit${until === null ? '' : `, until ${clockWords(until)}`}`
    }
    case 'run.provider_skipped': {
      const until = textOf(payload, 'limitedUntil')
      return `Skipped ${providerName(payload, 'provider')}: limited${until === null ? '' : ` until ${clockWords(until)}`}`
    }
    case 'run.provider_switched': {
      const model = textOf(payload, 'model')
      return `Switched to ${providerName(payload, 'to')}${model === null ? '' : ` (${model})`}`
    }
    case 'run.provider_unavailable':
      return withReason(
        `${providerName(payload, 'provider')} could not run`,
        textOf(payload, 'reason'),
      )
    case 'run.limited': {
      const at = textOf(payload, 'resumeAt')
      return at === null
        ? 'Waiting for a usage limit to reset'
        : `Waiting for the usage limit to reset; resumes ${clockWords(at)}`
    }
    case 'run.publishing':
      return 'Opening the pull request'
    case 'run.pr_opened':
      return pr === null ? 'Opened the pull request' : `Opened pull request #${String(pr)}`
    case 'run.publish_failed':
      return withReason('Could not open the pull request', textOf(payload, 'error'))
    case 'run.awaiting_review':
      return pr === null ? 'Waiting for your review' : `Waiting for your review of #${String(pr)}`
    case 'run.merged':
      return pr === null ? 'Merged the pull request' : `Merged pull request #${String(pr)}`
    case 'run.merge_failed':
      return withReason('Merge refused', textOf(payload, 'error'))
    case 'run.deploy_recovered':
      return 'Deploy recovered'
    case 'run.deploy_failed':
      return withReason('Deploy still failing', textOf(payload, 'error'))
    case 'run.no_failure':
      return 'No failed check found at this commit'
    case 'run.unfixable_failure':
      // The reason already leads with what this is.
      return textOf(payload, 'reason') ?? 'The failed step cannot be re-run in the sandbox'
    case 'run.not_reproduced':
      return 'The failed checks passed on unchanged code, so nothing was repaired'
    case 'run.sandbox_unavailable': {
      // The reason says what is wrong: Docker down, an image that will not pull. Without it
      // every wait reads as a slow Docker start.
      const reason =
        textOf(payload, 'reason')?.replace(/\.$/, '') ??
        'The sandbox could not run, so no fix could be tested'
      const at = textOf(payload, 'resumeAt')
      return at === null ? reason : `${reason}; tries again ${clockWords(at)}`
    }
    case 'run.resumed':
      return withReason('Carrying on from where it left off', textOf(payload, 'reason'))
    case 'run.escalated':
      return withReason('Escalated for maintainer review', textOf(payload, 'reason'))
    case 'run.stopped':
      return withReason('Cancelled by maintainer', textOf(payload, 'reason'))
    case 'run.hitl_approved':
      return 'Approved by maintainer for merge'
    case 'run.hitl_feedback':
      return withReason('Changes requested by maintainer', textOf(payload, 'reason'))
    case 'run.hitl_aborted':
      return withReason('Aborted by maintainer decision', textOf(payload, 'reason'))
    case 'run.gave_up':
      return gaveUpWords(payload)
    case 'run.aborted':
      return withReason('Aborted', textOf(payload, 'reason'))
    case 'run.failed':
      return withReason('Run failed', textOf(payload, 'reason'))
    case 'run.succeeded':
      return 'Run finished'
    case 'run.awaiting_hitl':
      return 'Handed over for review'
    default:
      return genericWords(event)
  }
}

const PROVIDER_NAMES: ReadonlyMap<string, string> = new Map([
  ['codex', 'Codex'],
  ['claude', 'Claude'],
  ['cursor', 'Cursor'],
])

function providerName(payload: Record<string, unknown>, key: string): string {
  const id = textOf(payload, key)
  return id === null ? 'The provider' : (PROVIDER_NAMES.get(id) ?? id)
}

/** "3:40 PM" today, with the day before it when the time is later than today. */
function clockWords(iso: string, now = new Date()): string {
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return iso
  const time = at.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  return at.toDateString() === now.toDateString()
    ? time
    : `${at.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}, ${time}`
}

interface Classified {
  readonly stage: number
  readonly phase: HealEventPhase
  /** The event names no stage of its own and sits in the one the run was already in. */
  readonly carried: boolean
}

function classify(event: AuditEvent, current: number | null): Classified {
  const known = EVENT_KINDS.get(event.eventType)
  if (known !== undefined && known.stage !== null) {
    if (event.eventType !== 'run.sandboxed') {
      return { stage: known.stage, phase: known.phase, carried: false }
    }
    // The sandbox finishing proves nothing by itself: only a `pass` lets the run go on, and a
    // row with no verdict is neither a pass nor a failure.
    const verdict = textOf(event.payload, 'verdict')
    const phase = verdict === 'pass' ? 'done' : verdict === null ? 'note' : 'fail'
    return { stage: known.stage, phase, carried: false }
  }
  const phase = known?.phase ?? 'note'
  const named = textOf(event.payload, 'stage')
  const stage = named === null || known !== undefined ? undefined : STAGE_BY_NAME.get(named)
  if (stage !== undefined) return { stage, phase, carried: false }
  return { stage: current ?? 0, phase, carried: true }
}

interface GroupDraft {
  readonly key: string
  readonly stage: number
  attempt: number | null
  failed: boolean
  readonly rows: HealTimelineRow[]
}

function latestDeploy(events: ReadonlyArray<AuditEvent>): 'recovered' | 'failed' | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (event?.eventType === 'run.deploy_recovered') return 'recovered'
    if (event?.eventType === 'run.deploy_failed') return 'failed'
  }
  return null
}

function stageStates(
  status: RunStatus,
  current: number | null,
  lastPhase: HealEventPhase | null,
  ran: ReadonlySet<number>,
  deployFailed: boolean,
): { states: HealStageState[]; active: number | null } {
  const states: HealStageState[] = HEAL_STAGES.map(() => 'waiting')
  const passUpTo = (end: number): void => {
    for (let stage = 0; stage < end; stage += 1) states[stage] = ran.has(stage) ? 'done' : 'skipped'
  }
  let active: number | null = null
  switch (healTone(status)) {
    case 'working':
      if (status === 'queued') {
        // Nothing runs while a run waits for a worker, the first time or between retries.
        if (current !== null) {
          passUpTo(current)
          if (lastPhase === 'fail') states[current] = 'failed'
        }
        break
      }
      if (current === null) {
        active = 0
      } else {
        passUpTo(current)
        if (lastPhase === 'fail') states[current] = 'failed'
        else if (lastPhase !== 'done') active = current
        else {
          states[current] = 'done'
          // A finished stage with the run still moving means the next one has begun.
          if (current < LAST_STAGE) active = current + 1
        }
      }
      if (active !== null) states[active] = 'running'
      break
    case 'attention':
      passUpTo(LAST_STAGE)
      states[LAST_STAGE] = 'review'
      break
    case 'success':
      passUpTo(LAST_STAGE)
      states[LAST_STAGE] = deployFailed ? 'failed' : 'done'
      break
    case 'failure':
      if (current !== null) {
        passUpTo(current)
        states[current] = 'failed'
      }
      break
    case 'quiet':
      if (current !== null) {
        passUpTo(current)
        states[current] = lastPhase === 'fail' ? 'failed' : 'done'
      }
      break
  }
  return { states, active }
}

function lastEvent(events: ReadonlyArray<AuditEvent>, type: string): AuditEvent | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (event !== undefined && event.eventType === type) return event
  }
  return null
}

function closingLine(
  status: RunStatus,
  events: ReadonlyArray<AuditEvent>,
  prNumber: number | null,
): HealClosingLine | null {
  switch (status) {
    case 'succeeded': {
      const deploy = latestDeploy(events)
      if (deploy === 'failed') return { text: 'Deploy still failing', tone: 'destructive' }
      if (deploy === 'recovered') return { text: 'Deploy recovered', tone: 'success' }
      return {
        text: prNumber === null ? 'Merged' : `Merged pull request #${String(prNumber)}`,
        tone: 'success',
      }
    }
    case 'awaiting_hitl':
      return { text: 'Waiting for your review', tone: 'attention' }
    case 'changes_requested':
      return { text: 'Changes requested', tone: 'attention' }
    case 'report_only':
      return { text: 'Report only: no pull request was opened', tone: 'default' }
    case 'aborted': {
      const aborted = lastEvent(events, 'run.aborted')
      return {
        text: withReason('Aborted', aborted === null ? null : textOf(aborted.payload, 'reason')),
        tone: 'destructive',
      }
    }
    case 'failed': {
      const gaveUp = lastEvent(events, 'run.gave_up')
      if (gaveUp !== null) return { text: gaveUpWords(gaveUp.payload), tone: 'destructive' }
      for (let index = events.length - 1; index >= 0; index -= 1) {
        const payload = events[index]?.payload
        if (payload === undefined) continue
        const reason = textOf(payload, 'reason') ?? textOf(payload, 'error')
        if (reason !== null) return { text: withReason('Failed', reason), tone: 'destructive' }
      }
      return { text: 'Failed', tone: 'destructive' }
    }
    case 'queued':
    case 'running':
    case 'publishing':
      return null
  }
}

/**
 * Groups a run's audit events by the stage they belong to, in the order they happened. A stage
 * the run comes back to (a second repair attempt) gets a second group, so the transcript stays a
 * timeline; `stages` then reports each stage as its newest visit left it. No event is dropped:
 * one this build has never heard of lands in the stage the run was in, under its own name.
 */
export function buildHealTimeline(input: {
  readonly status: RunStatus
  readonly events: ReadonlyArray<AuditEvent>
  /** The run's pull request, when the caller knows it from somewhere surer than the events. */
  readonly prNumber: number | null
}): HealTimeline {
  // The API answers oldest first; sorting keeps a late-arriving row from breaking a group in two.
  const events = [...input.events].sort((a, b) => {
    const delta = timeOf(a.createdAt) - timeOf(b.createdAt)
    return Number.isNaN(delta) ? 0 : delta
  })

  const drafts: GroupDraft[] = []
  const visits = new Map<number, number>()
  let current: number | null = null
  let lastPhase: HealEventPhase | null = null
  let attempts = 1
  let prNumber = input.prNumber

  for (const event of events) {
    const { stage, phase, carried } = classify(event, current)
    // A carried event's `attempt` counts the queue's retries, not the repair's.
    const attempt = carried ? null : numberOf(event.payload, 'attempt')
    if (attempt !== null) attempts = Math.max(attempts, attempt)
    if (input.prNumber === null) prNumber = numberOf(event.payload, 'prNumber') ?? prNumber

    let draft = drafts.at(-1)
    const nextAttempt =
      draft !== undefined && attempt !== null && draft.attempt !== null && draft.attempt !== attempt
    if (draft === undefined || draft.stage !== stage || nextAttempt) {
      const visit = visits.get(stage) ?? 0
      visits.set(stage, visit + 1)
      draft = {
        key: `${String(stage)}-${String(visit)}`,
        stage,
        attempt: null,
        failed: false,
        rows: [],
      }
      drafts.push(draft)
      // What the stage before said is not news about this one.
      lastPhase = null
    }
    if (draft.attempt === null) draft.attempt = attempt
    if (phase === 'fail') draft.failed = true
    if (phase !== 'note') lastPhase = phase
    const durationMs = numberOf(event.payload, 'durationMs')
    draft.rows.push({
      id: event.id,
      eventType: event.eventType,
      summary: describeHealEvent(event),
      at: event.createdAt,
      durationMs: durationMs !== null && durationMs >= 0 ? durationMs : null,
      phase,
      tone: phase === 'fail' ? 'destructive' : 'default',
    })
    current = stage
  }

  const deployFailed = latestDeploy(events) === 'failed'
  const { states, active } = stageStates(
    input.status,
    current,
    lastPhase,
    new Set(visits.keys()),
    deployFailed,
  )
  const moving = healTone(input.status) === 'working'
  const newestAt = events.at(-1)?.createdAt ?? null

  const groups: HealTimelineGroup[] = drafts.map((draft, index) => {
    const isLast = index === drafts.length - 1
    const stageState = states[draft.stage] ?? 'waiting'
    const state: HealTimelineGroup['state'] = !isLast
      ? draft.failed
        ? 'failed'
        : 'done'
      : stageState === 'skipped'
        ? 'done'
        : stageState
    const startedAt = draft.rows[0]?.at ?? null
    const settled = state === 'done' || state === 'failed'
    const measured = draft.rows.reduce<number | null>(
      (sum, row) => (row.durationMs === null ? sum : (sum ?? 0) + row.durationMs),
      null,
    )
    // Without a measured time, a stage lasted from its first event to its last. Not to the next
    // stage's first: a pull request that waited a day for its review did not take a day to open.
    const endedAt = draft.rows.at(-1)?.at ?? null
    const span = startedAt === null || endedAt === null ? 0 : timeOf(endedAt) - timeOf(startedAt)
    return {
      key: draft.key,
      stage: draft.stage,
      title: HEAL_STAGES[draft.stage] ?? 'Stage',
      attempt: draft.attempt,
      state,
      durationMs: !settled ? null : (measured ?? (span > 0 ? span : null)),
      startedAt,
      rows: draft.rows,
    }
  })

  // The stage that has begun without an event of its own still gets a group, so the working
  // line has a thread to end. Its key is the one its first real event will produce.
  if (active !== null && (current === null || active !== current)) {
    groups.push({
      key: `${String(active)}-${String(visits.get(active) ?? 0)}`,
      stage: active,
      title: HEAL_STAGES[active] ?? 'Stage',
      attempt: null,
      state: 'running',
      durationMs: null,
      startedAt: null,
      rows: [],
    })
  }

  const stages: HealStageSummary[] = HEAL_STAGES.map((title, stage) => {
    const state = states[stage] ?? 'waiting'
    const newest = groups.findLast((group) => group.stage === stage)
    return {
      stage,
      title,
      state,
      durationMs: state === 'done' || state === 'failed' ? (newest?.durationMs ?? null) : null,
      groupKey: newest?.key ?? null,
    }
  })

  let working: HealWorkingLine | null = null
  if (moving) {
    const activeGroup = active === null ? undefined : groups.findLast((g) => g.stage === active)
    working =
      input.status === 'queued'
        ? { verb: 'Queued', groupKey: null, since: newestAt }
        : active === null || activeGroup === undefined
          ? {
              verb: lastPhase === 'fail' ? 'Retrying' : 'Finishing',
              groupKey: null,
              since: newestAt,
            }
          : {
              verb: HEAL_STAGE_VERBS[active] ?? 'Working',
              groupKey: activeGroup.key,
              since: activeGroup.startedAt ?? newestAt,
            }
  }

  return {
    groups,
    stages,
    attempts,
    working,
    closing: closingLine(input.status, events, prNumber),
  }
}

/** The words for a run's pull request, from where the run stands. */
export function pullRequestStateLabel(status: RunStatus): string {
  switch (status) {
    case 'awaiting_hitl':
      return 'Waiting for your review'
    case 'changes_requested':
      return 'Changes requested'
    case 'succeeded':
      return 'Merged'
    case 'aborted':
      return 'Closed'
    case 'queued':
    case 'running':
    case 'report_only':
    case 'publishing':
    case 'failed':
      return 'Open'
  }
}

/** `<1s`, `41s`, `2m 5s`, `1h 3m`: a duration as the transcript prints it, floored. */
export function formatHealDuration(durationMs: number): string {
  if (!Number.isFinite(durationMs) || durationMs < 1000) return '<1s'
  const totalSeconds = Math.floor(durationMs / 1000)
  if (totalSeconds < 60) return `${String(totalSeconds)}s`
  const totalMinutes = Math.floor(totalSeconds / 60)
  if (totalMinutes < 60) return `${String(totalMinutes)}m ${String(totalSeconds % 60)}s`
  return `${String(Math.floor(totalMinutes / 60))}h ${String(totalMinutes % 60)}m`
}

export function shortSha(sha: string): string {
  return sha.slice(0, 7)
}
