// Ported from traycer clients/gui-app/src/components/layout/tabs/side-strip/side-tab-live-agents.ts
// (MIT). Traycer counts a task's live agents by tier off the served activity plane; a heal has
// one agent, the hosted pipeline, so this is a thin adapter over `useHealActivity`.
import { useHealActivity, type HealActivity } from '@/hooks/heals/use-heal-activity'
import { type SideTabLiveAgents } from './agent-meter'

/** A tab that is not a heal: no agents, and no claim about any machine. */
export const NO_LIVE_AGENTS: SideTabLiveAgents = {
  turn: 0,
  background: 0,
  coverage: 'indeterminate',
}

// Two fixed answers, so a row that reads them never re-renders on a new object.
const IDLE_HEAL_AGENTS: SideTabLiveAgents = { turn: 0, background: 0, coverage: 'covered' }
const WORKING_HEAL_AGENTS: SideTabLiveAgents = { turn: 1, background: 0, coverage: 'covered' }

/**
 * A heal's live agents by tier: one in a turn while the pipeline runs, none
 * otherwise. The API always answers for its own runs (`served`), which is the
 * meter's `covered`: an empty count means idle.
 */
export function sideTabLiveAgentsOf(activity: HealActivity): SideTabLiveAgents {
  return activity.turn === 1 ? WORKING_HEAL_AGENTS : IDLE_HEAL_AGENTS
}

/** {@link sideTabLiveAgentsOf} for one heal; nothing for a tab that is not a heal. */
export function useSideTabLiveAgents(runId: string | null): SideTabLiveAgents {
  const activity = useHealActivity(runId)
  return runId === null ? NO_LIVE_AGENTS : sideTabLiveAgentsOf(activity)
}

/** Whether the counts are a floor: agents known, on a plane that misses a machine. */
export function sideTabAgentsAreFloor(agents: SideTabLiveAgents): boolean {
  return agents.coverage === 'unserved' && agents.turn + agents.background > 0
}

/** "1 running", or `null` with no live agent. */
export function sideTabAgentCounts(agents: SideTabLiveAgents): string | null {
  const parts: string[] = []
  if (agents.turn > 0) parts.push(`${String(agents.turn)} running`)
  if (agents.background > 0) {
    parts.push(`${String(agents.background)} background`)
  }
  return parts.length === 0 ? null : parts.join(' · ')
}
