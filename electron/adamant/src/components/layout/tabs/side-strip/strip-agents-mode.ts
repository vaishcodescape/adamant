// Stands in for traycer clients/gui-app/src/components/layout/tabs/side-strip/strip-agents-mode.ts
// (MIT). The agent tree inside a tab and the "agents in the strip" mode belonged to Traycer's
// live agents (dropped). Adamant sections the strip by what each heal is doing.
/** Never: a heal row does not nest agent rows. */
export function useLiveAgentsInStrip(): boolean {
  return false
}

/** Always: the side strip groups rows into Needs you, Working and Idle. */
export function useSectionedStrip(): boolean {
  return true
}
