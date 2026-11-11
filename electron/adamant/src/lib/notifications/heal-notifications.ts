import { type RunStatus } from '@adamant/shared'

/**
 * Which heal changes raise an operating-system notification, and the record that keeps one
 * state from being announced twice. Pure, so the rules can be tested without a window: the
 * watcher supplies what the heal directory holds and whether the window is in front, and shows
 * whatever this returns.
 */

/** A pull request waiting for review, a heal that ended without a fix, a pull request merged. */
export const HEAL_NOTIFICATION_KINDS = ['review', 'failed', 'merged'] as const
export type HealNotificationKind = (typeof HEAL_NOTIFICATION_KINDS)[number]

export type HealNotificationSwitches = Readonly<Record<HealNotificationKind, boolean>>

export const DEFAULT_HEAL_NOTIFICATION_SWITCHES: HealNotificationSwitches = {
  review: true,
  failed: true,
  merged: true,
}

/**
 * What has been announced so far. `scope` names whose heals these are, so another account's
 * heals (or the sample session's) are never read as changes to this one's.
 */
export interface AnnouncedHeals {
  /** `source:userId` of the session the record belongs to; null before the first reading. */
  readonly scope: string | null
  /** The state last announced for each run, oldest record first. */
  readonly announced: Readonly<Record<string, HealNotificationKind>>
}

export const EMPTY_ANNOUNCED_HEALS: AnnouncedHeals = { scope: null, announced: {} }

/** Enough for every heal a strip or a history page shows; a run past it only ever reads as new. */
export const ANNOUNCED_HEAL_LIMIT = 500

/** A burst (the app back after a night of heals) stays a few notifications, not a wall. */
export const HEAL_NOTIFICATIONS_PER_READING = 3

export interface ObservedHeal {
  readonly runId: string
  readonly status: RunStatus
  /** "repo · short sha", as on the heal's tab. */
  readonly title: string
}

export interface HealNotification {
  readonly runId: string
  readonly kind: HealNotificationKind
  readonly title: string
  readonly body: string
}

/**
 * The notifiable state a status is, or null for one that announces nothing. `changes_requested`
 * is null on purpose: it is the person's own answer to a review, so it is the pipeline's turn.
 */
export function healNotificationKind(status: RunStatus): HealNotificationKind | null {
  switch (status) {
    case 'awaiting_hitl':
      return 'review'
    case 'failed':
    case 'aborted':
      return 'failed'
    case 'succeeded':
      return 'merged'
    case 'queued':
    case 'running':
    case 'report_only':
    case 'changes_requested':
    case 'publishing':
      return null
  }
}

function healNotification(heal: ObservedHeal, kind: HealNotificationKind): HealNotification {
  switch (kind) {
    case 'review':
      return {
        runId: heal.runId,
        kind,
        title: 'Pull request needs review',
        body: `${heal.title} is waiting for your review.`,
      }
    case 'failed':
      return heal.status === 'aborted'
        ? {
            runId: heal.runId,
            kind,
            title: 'Heal aborted',
            body: `${heal.title} was stopped before it finished.`,
          }
        : {
            runId: heal.runId,
            kind,
            title: 'Heal failed',
            body: `${heal.title} ended without a fix. Open it to see why.`,
          }
    case 'merged':
      return {
        runId: heal.runId,
        kind,
        title: 'Pull request merged',
        body: `The fix for ${heal.title} was merged.`,
      }
  }
}

function sameAnnounced(
  a: Readonly<Record<string, HealNotificationKind>>,
  b: Readonly<Record<string, HealNotificationKind>>,
): boolean {
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key])
}

/**
 * One reading of the heal list against what was announced before it.
 *
 * - The first reading for a session (a new account, the sample session, a first launch) only
 *   takes note: everything already in a notifiable state is recorded and nothing is raised, so
 *   signing in does not announce a history of old heals.
 * - After that, a heal raises one notification when it enters a notifiable state it was not
 *   last announced in. A heal that goes back to work is forgotten, so a second review of the
 *   same heal is announced again.
 * - A state is recorded whether or not its notification was shown. One passed over because its
 *   kind is switched off, or because the window was in front, must not appear later when the
 *   switch is turned on or the window loses focus: by then it is old news.
 *
 * The returned record is the argument itself when nothing changed, so a store can skip a write.
 */
export function planHealNotifications(input: {
  readonly scope: string
  readonly record: AnnouncedHeals
  /** Newest first, as the heal directory orders them. */
  readonly heals: ReadonlyArray<ObservedHeal>
  readonly switches: HealNotificationSwitches
  /** The window is in front and notifications are wanted only while it is not. */
  readonly suppressed: boolean
}): { readonly record: AnnouncedHeals; readonly raise: ReadonlyArray<HealNotification> } {
  const { scope, record, heals } = input
  const baseline = record.scope !== scope
  const announced: Record<string, HealNotificationKind> = baseline ? {} : { ...record.announced }
  const raise: HealNotification[] = []

  for (const heal of heals) {
    const kind = healNotificationKind(heal.status)
    if (kind === null) {
      delete announced[heal.runId]
      continue
    }
    if (announced[heal.runId] === kind) continue
    // Re-inserted, so the newest record is the last one and the cap below drops the oldest.
    delete announced[heal.runId]
    announced[heal.runId] = kind
    if (baseline || input.suppressed || !input.switches[kind]) continue
    if (raise.length < HEAL_NOTIFICATIONS_PER_READING) raise.push(healNotification(heal, kind))
  }

  const entries = Object.entries(announced)
  const kept =
    entries.length > ANNOUNCED_HEAL_LIMIT
      ? Object.fromEntries(entries.slice(entries.length - ANNOUNCED_HEAL_LIMIT))
      : announced
  if (!baseline && sameAnnounced(kept, record.announced)) return { record, raise }
  return { record: { scope, announced: kept }, raise }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Saved switches, read back: a missing or foreign value is the default (on). */
export function readHealNotificationSwitches(saved: unknown): HealNotificationSwitches {
  const raw = isRecord(saved) ? saved : {}
  return {
    review:
      typeof raw.review === 'boolean' ? raw.review : DEFAULT_HEAL_NOTIFICATION_SWITCHES.review,
    failed:
      typeof raw.failed === 'boolean' ? raw.failed : DEFAULT_HEAL_NOTIFICATION_SWITCHES.failed,
    merged:
      typeof raw.merged === 'boolean' ? raw.merged : DEFAULT_HEAL_NOTIFICATION_SWITCHES.merged,
  }
}

/** A saved record, read back: only known kinds under string ids, and no more than the cap. */
export function readAnnouncedHeals(saved: unknown): AnnouncedHeals {
  if (!isRecord(saved)) return EMPTY_ANNOUNCED_HEALS
  const scope = typeof saved.scope === 'string' && saved.scope.length > 0 ? saved.scope : null
  const entries = isRecord(saved.announced)
    ? Object.entries(saved.announced).flatMap(([runId, kind]) => {
        const known = HEAL_NOTIFICATION_KINDS.find((candidate) => candidate === kind)
        return known === undefined || runId.length === 0 ? [] : [[runId, known] as const]
      })
    : []
  if (scope === null) return EMPTY_ANNOUNCED_HEALS
  return {
    scope,
    announced: Object.fromEntries(
      entries.slice(Math.max(0, entries.length - ANNOUNCED_HEAL_LIMIT)),
    ),
  }
}
