/** Never: a heal row does not nest agent rows. */
export function useLiveAgentsInStrip(): boolean {
  return false
}

/** Always: the side strip groups rows into Needs you, Working and Idle. */
export function useSectionedStrip(): boolean {
  return true
}
