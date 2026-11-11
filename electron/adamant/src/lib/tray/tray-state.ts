import { type ApiHealth, type TrayHeal, type TrayState } from '@adamant/shared'
import { HEAL_STATUS_LABEL, healTone } from '@/components/heals/heal-status'
import { type Session } from '@/hooks/api/use-auth-status'
import { type HealEntry } from '@/stores/heals/heal-directory-store'

/** The most heals pushed to the menu; main shows five and folds the rest into "More". */
const TRAY_HEAL_LIMIT = 12

function host(apiUrl: string): string {
  try {
    return new URL(apiUrl).host
  } catch {
    return apiUrl
  }
}

/**
 * What the menu-bar menu shows, from what the window already knows. Heals that need the person
 * lead, then the ones still running, then the rest, each newest first: the menu is read from
 * the top, away from the app, so the top is what cannot wait.
 */
export function trayStateFor(input: {
  readonly session: Session
  /** Run ids, newest first. */
  readonly order: ReadonlyArray<string>
  readonly heals: Readonly<Record<string, HealEntry>>
  /** Run ids that need the person, as the strip's Needs you section lists them. */
  readonly needsYou: ReadonlyArray<string>
  readonly health: ApiHealth | undefined
}): TrayState {
  const { session } = input
  if (session.status !== 'signed-in') {
    return {
      heals: [],
      indicator: 'idle',
      needsYouCount: 0,
      auth: session.status === 'pending' ? 'signing-in' : 'signed-out',
      account: null,
      statusLine: null,
    }
  }
  const waiting = new Set(input.needsYou)
  const rank = (heal: HealEntry): number =>
    waiting.has(heal.runId) ? 0 : healTone(heal.status) === 'working' ? 1 : 2
  const entries = input.order
    .map((runId) => input.heals[runId])
    .filter((heal): heal is HealEntry => heal !== undefined)
  // `sort` is stable, so each rank keeps the newest-first order it arrived in.
  const sorted = [...entries].sort((a, b) => rank(a) - rank(b))
  const heals: TrayHeal[] = sorted.slice(0, TRAY_HEAL_LIMIT).map((heal) => ({
    runId: heal.runId,
    title: heal.title,
    subtitle:
      waiting.has(heal.runId) && healTone(heal.status) === 'attention'
        ? 'Needs review'
        : HEAL_STATUS_LABEL[heal.status],
  }))
  const working = entries.some((heal) => healTone(heal.status) === 'working')
  const demo = session.source === 'demo'
  const { username, email } = session.user
  const health = input.health
  return {
    heals,
    indicator: waiting.size > 0 ? 'attention' : working ? 'working' : 'idle',
    needsYouCount: waiting.size,
    auth: 'signed-in',
    account: demo
      ? `${username} (Sample data)`
      : email === null
        ? username
        : `${username} (${email})`,
    // The sample session never calls the API, so its reach says nothing about this window.
    statusLine:
      demo || health === undefined
        ? null
        : `API ${host(session.apiUrl)} · ${health.ok ? `${health.latencyMs ?? 0}ms` : 'unreachable'}`,
  }
}
