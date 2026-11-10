// Stands in for traycer clients/gui-app/src/lib/agent-activity.ts (MIT). Traycer reconciles a
// served plane of live agents per epic and per host (dropped: hosts, multi-agent tasks). A heal
// has one agent, the hosted pipeline, so only the two vocabularies the strip's meter and status
// glyphs are typed by remain.

export type AgentActivityTier = 'turn' | 'background'

/**
 * What the served activity plane can say about an entity. Only `covered` makes an empty count
 * mean idle. Adamant's API always answers for its own runs, so a heal is always `covered`; the
 * other two stay in the type because the ported meter and hover card branch on them.
 */
export type AgentActivityCoverage = 'covered' | 'unserved' | 'indeterminate'
