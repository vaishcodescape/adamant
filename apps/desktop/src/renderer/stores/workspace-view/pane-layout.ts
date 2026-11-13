// The arrangement of a workspace shell's canvas: the open panes as tabs, in one group or two.
// Pure and import-free, so node:test loads it as it is. A heal and a local workspace both keep
// their layout in this shape; what differs between them is the policy at the bottom of each call.

export type PaneGroupId = 'primary' | 'secondary'

/** How two groups sit: `row` side by side, `column` stacked. */
export type SplitDirection = 'row' | 'column'

export interface PaneGroup<Id extends string = string> {
  readonly tabs: ReadonlyArray<Id>
  readonly active: Id
}

export interface PaneLayout<Id extends string = string> {
  /** Always holds the anchor pane, which is why this group can never be empty. */
  readonly primary: PaneGroup<Id>
  /** The group beside or below the first one; null while the canvas is not split. */
  readonly secondary: PaneGroup<Id> | null
  /** The group that was used last: only its active tab carries the primary line. */
  readonly focused: PaneGroupId
  /** The first group's share of the canvas along the split while it is split. */
  readonly splitRatio: number
  readonly direction: SplitDirection
}

export interface PanePolicy<Id extends string = string> {
  /** The pane the surface is about. It stays open, first in the first group, and never moves. */
  readonly anchor: Id
  /** What a pane is (a terminal, a file). Tabs of one kind sit together in a strip. */
  readonly kindOf: (pane: Id) => string
}

export const SPLIT_MIN_RATIO = 0.25
export const SPLIT_MAX_RATIO = 0.75
export const SPLIT_DEFAULT_RATIO = 0.5
// Enough to hold any arrangement a person made on purpose; a saved file cannot grow past it.
export const MAX_TABS_PER_GROUP = 40

export function defaultPaneLayout<Id extends string>(anchor: Id): PaneLayout<Id> {
  return {
    primary: { tabs: [anchor], active: anchor },
    secondary: null,
    focused: 'primary',
    splitRatio: SPLIT_DEFAULT_RATIO,
    direction: 'row',
  }
}

export function clampSplitRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return SPLIT_DEFAULT_RATIO
  return Math.min(SPLIT_MAX_RATIO, Math.max(SPLIT_MIN_RATIO, ratio))
}

export function paneGroupOf<Id extends string>(
  layout: PaneLayout<Id>,
  pane: Id,
): PaneGroupId | null {
  if (layout.primary.tabs.includes(pane)) return 'primary'
  if (layout.secondary !== null && layout.secondary.tabs.includes(pane)) return 'secondary'
  return null
}

export function paneGroup<Id extends string>(
  layout: PaneLayout<Id>,
  group: PaneGroupId,
): PaneGroup<Id> | null {
  return group === 'primary' ? layout.primary : layout.secondary
}

/** The group the next action applies to: the focused one, or the first if that one is gone. */
export function focusedPaneGroup<Id extends string>(layout: PaneLayout<Id>): PaneGroupId {
  return layout.focused === 'secondary' && layout.secondary !== null ? 'secondary' : 'primary'
}

function withGroup<Id extends string>(
  layout: PaneLayout<Id>,
  group: PaneGroupId,
  next: PaneGroup<Id>,
): PaneLayout<Id> {
  return group === 'primary' ? { ...layout, primary: next } : { ...layout, secondary: next }
}

/** The group without one tab, its neighbour to the left taking over if that tab was showing. */
function withoutTab<Id extends string>(group: PaneGroup<Id>, pane: Id): PaneGroup<Id> | null {
  const index = group.tabs.indexOf(pane)
  const tabs = group.tabs.filter((tab) => tab !== pane)
  const fallback = tabs[Math.max(0, index - 1)]
  if (fallback === undefined) return null
  return { tabs, active: group.active === pane ? fallback : group.active }
}

/** Where a new tab goes: after the last tab of its kind, or at the end when it is the first. */
export function insertBesideKind<Id extends string>(
  tabs: ReadonlyArray<Id>,
  pane: Id,
  kindOf: (pane: Id) => string,
): Id[] {
  const kind = kindOf(pane)
  let last = -1
  tabs.forEach((tab, index) => {
    if (kindOf(tab) === kind) last = index
  })
  const at = last === -1 ? tabs.length : last + 1
  return [...tabs.slice(0, at), pane, ...tabs.slice(at)]
}

/** Whether a tab starts a run of its kind: where the strip draws the gap between kinds. */
export function startsKindRun<Id extends string>(
  tabs: ReadonlyArray<Id>,
  index: number,
  kindOf: (pane: Id) => string,
): boolean {
  const tab = tabs[index]
  const previous = tabs[index - 1]
  return tab !== undefined && previous !== undefined && kindOf(tab) !== kindOf(previous)
}

/** Tabs with each kind gathered where it first appears; the order inside a kind is kept. */
function gatherKinds<Id extends string>(
  tabs: ReadonlyArray<Id>,
  kindOf: (pane: Id) => string,
): Id[] {
  const runs = new Map<string, Id[]>()
  for (const tab of tabs) {
    const kind = kindOf(tab)
    const run = runs.get(kind)
    if (run === undefined) runs.set(kind, [tab])
    else run.push(tab)
  }
  return [...runs.values()].flat()
}

/** Shows a pane: where it is already open, or as a new tab beside its kind in the focused group. */
export function openPane<Id extends string>(
  layout: PaneLayout<Id>,
  pane: Id,
  policy: PanePolicy<Id>,
): PaneLayout<Id> {
  const open = paneGroupOf(layout, pane)
  if (open !== null) return selectPane(layout, open, pane)
  const target = focusedPaneGroup(layout)
  const group = paneGroup(layout, target) ?? layout.primary
  return withGroup(layout, target, {
    tabs: insertBesideKind(group.tabs, pane, policy.kindOf),
    active: pane,
  })
}

export function selectPane<Id extends string>(
  layout: PaneLayout<Id>,
  group: PaneGroupId,
  pane: Id,
): PaneLayout<Id> {
  const current = paneGroup(layout, group)
  if (current === null || !current.tabs.includes(pane)) return layout
  if (current.active === pane && layout.focused === group) return layout
  return { ...withGroup(layout, group, { ...current, active: pane }), focused: group }
}

export function focusPaneGroup<Id extends string>(
  layout: PaneLayout<Id>,
  group: PaneGroupId,
): PaneLayout<Id> {
  if (layout.focused === group || paneGroup(layout, group) === null) return layout
  return { ...layout, focused: group }
}

/** Moves focus to the group that does not have it; nothing happens while there is only one. */
export function focusOtherPaneGroup<Id extends string>(layout: PaneLayout<Id>): PaneLayout<Id> {
  if (layout.secondary === null) return layout
  return { ...layout, focused: focusedPaneGroup(layout) === 'primary' ? 'secondary' : 'primary' }
}

/** Shows the tab after (or before) the showing one in the focused group, wrapping at the ends. */
export function cyclePane<Id extends string>(layout: PaneLayout<Id>, step: 1 | -1): PaneLayout<Id> {
  const target = focusedPaneGroup(layout)
  const group = paneGroup(layout, target)
  if (group === null || group.tabs.length < 2) return layout
  const index = group.tabs.indexOf(group.active)
  const next = group.tabs[(index + step + group.tabs.length) % group.tabs.length]
  return next === undefined ? layout : selectPane(layout, target, next)
}

export function closeSecondaryPaneGroup<Id extends string>(layout: PaneLayout<Id>): PaneLayout<Id> {
  if (layout.secondary === null) return layout
  return { ...layout, secondary: null, focused: 'primary' }
}

/** Closes a tab. Closing the second group's last tab closes the group with it. */
export function closePane<Id extends string>(
  layout: PaneLayout<Id>,
  pane: Id,
  policy: PanePolicy<Id>,
): PaneLayout<Id> {
  if (pane === policy.anchor) return layout
  const group = paneGroupOf(layout, pane)
  const current = group === null ? null : paneGroup(layout, group)
  if (group === null || current === null) return layout
  const next = withoutTab(current, pane)
  if (next === null) return closeSecondaryPaneGroup(layout)
  return withGroup(layout, group, next)
}

/** The group reduced to the tabs `keep` allows, with `pane` showing. The anchor always stays. */
function keepTabs<Id extends string>(
  layout: PaneLayout<Id>,
  group: PaneGroupId,
  pane: Id,
  policy: PanePolicy<Id>,
  keep: (tab: Id, index: number, at: number) => boolean,
): PaneLayout<Id> {
  const current = paneGroup(layout, group)
  if (current === null) return layout
  const at = current.tabs.indexOf(pane)
  if (at === -1) return layout
  const tabs = current.tabs.filter((tab, index) => tab === policy.anchor || keep(tab, index, at))
  if (tabs.length === current.tabs.length) return layout
  const active = tabs.includes(current.active) ? current.active : pane
  return { ...withGroup(layout, group, { tabs, active }), focused: group }
}

/** Closes every other tab in the pane's group. */
export function closeOtherPanes<Id extends string>(
  layout: PaneLayout<Id>,
  group: PaneGroupId,
  pane: Id,
  policy: PanePolicy<Id>,
): PaneLayout<Id> {
  return keepTabs(layout, group, pane, policy, (tab) => tab === pane)
}

/** Closes the tabs after the pane in its group. */
export function closePanesToRight<Id extends string>(
  layout: PaneLayout<Id>,
  group: PaneGroupId,
  pane: Id,
  policy: PanePolicy<Id>,
): PaneLayout<Id> {
  return keepTabs(layout, group, pane, policy, (_tab, index, at) => index <= at)
}

/**
 * Where a dragged tab may land among `tabs` (the target group's, which may still hold it),
 * given the tab it was dropped in front of. The answer is an index into those tabs without the
 * dragged one. A tab stays with its kind: among others of its kind it can take any place in
 * their run; alone of its kind it goes to the nearest gap between two kinds. Nothing lands in
 * front of the anchor.
 */
export function paneDropIndex<Id extends string>(
  tabs: ReadonlyArray<Id>,
  pane: Id,
  index: number,
  policy: PanePolicy<Id>,
): number {
  const from = tabs.indexOf(pane)
  const rest = tabs.filter((tab) => tab !== pane)
  const floor = rest[0] === policy.anchor ? 1 : 0
  const wanted = Number.isFinite(index) ? Math.trunc(index) : rest.length
  const shifted = from !== -1 && from < wanted ? wanted - 1 : wanted
  const at = Math.min(rest.length, Math.max(floor, shifted))

  const kind = policy.kindOf(pane)
  const kinds = rest.map((tab) => policy.kindOf(tab))
  const first = kinds.indexOf(kind)
  if (first !== -1) return Math.min(kinds.lastIndexOf(kind) + 1, Math.max(first, floor, at))

  const isGap = (position: number): boolean =>
    position <= floor || position >= rest.length || kinds[position - 1] !== kinds[position]
  let left = at
  while (!isGap(left)) left -= 1
  let right = at
  while (!isGap(right)) right += 1
  return at - left <= right - at ? left : right
}

/**
 * Drops a tab into a group in front of the tab now at `index` there, subject to
 * `paneDropIndex`. The tab shows in its new group, which takes the focus; a second group left
 * empty closes.
 */
export function movePane<Id extends string>(
  layout: PaneLayout<Id>,
  pane: Id,
  toGroup: PaneGroupId,
  index: number,
  policy: PanePolicy<Id>,
): PaneLayout<Id> {
  if (pane === policy.anchor) return layout
  const fromGroup = paneGroupOf(layout, pane)
  const target = paneGroup(layout, toGroup)
  if (fromGroup === null || target === null) return layout
  const at = paneDropIndex(target.tabs, pane, index, policy)
  const rest = target.tabs.filter((tab) => tab !== pane)
  const tabs = [...rest.slice(0, at), pane, ...rest.slice(at)]

  if (fromGroup === toGroup) {
    const unchanged = tabs.every((tab, position) => tab === target.tabs[position])
    if (unchanged) return selectPane(layout, toGroup, pane)
    return { ...withGroup(layout, toGroup, { tabs, active: pane }), focused: toGroup }
  }
  const source = paneGroup(layout, fromGroup)
  const remaining = source === null ? null : withoutTab(source, pane)
  const moved = withGroup(layout, toGroup, { tabs, active: pane })
  if (remaining === null) {
    // Only the second group can be emptied: the first always keeps the anchor.
    return { ...moved, secondary: null, focused: 'primary' }
  }
  return { ...withGroup(moved, fromGroup, remaining), focused: toGroup }
}

/** Sends a tab to the group it is not in, making the second group if there is none yet. */
export function movePaneToOtherGroup<Id extends string>(
  layout: PaneLayout<Id>,
  pane: Id,
  policy: PanePolicy<Id>,
): PaneLayout<Id> {
  if (pane === policy.anchor) return layout
  const fromGroup = paneGroupOf(layout, pane)
  if (fromGroup === null) return layout
  if (fromGroup === 'secondary') {
    return movePane(layout, pane, 'primary', layout.primary.tabs.length, policy)
  }
  if (layout.secondary !== null) {
    const end = insertBesideKind(layout.secondary.tabs, pane, policy.kindOf).indexOf(pane)
    return movePane(layout, pane, 'secondary', end, policy)
  }
  const primary = withoutTab(layout.primary, pane)
  if (primary === null) return layout
  return { ...layout, primary, secondary: { tabs: [pane], active: pane }, focused: 'secondary' }
}

/**
 * Splits a tab off into the second group, beside (`row`) or below (`column`) the first. Two
 * groups is the limit: a tab already in the second group only turns the split.
 */
export function splitPane<Id extends string>(
  layout: PaneLayout<Id>,
  pane: Id,
  direction: SplitDirection,
  policy: PanePolicy<Id>,
): PaneLayout<Id> {
  if (pane === policy.anchor) return layout
  const group = paneGroupOf(layout, pane)
  if (group === null) return layout
  if (group === 'secondary') {
    const turned = layout.direction === direction ? layout : { ...layout, direction }
    return selectPane(turned, 'secondary', pane)
  }
  return { ...movePaneToOtherGroup(layout, pane, policy), direction }
}

export function setPaneSplitRatio<Id extends string>(
  layout: PaneLayout<Id>,
  ratio: number,
): PaneLayout<Id> {
  const splitRatio = clampSplitRatio(ratio)
  return splitRatio === layout.splitRatio ? layout : { ...layout, splitRatio }
}

function field(value: unknown, key: string): unknown {
  return value !== null && typeof value === 'object' ? Reflect.get(value, key) : undefined
}

function sanitizeGroup<Id extends string>(
  value: unknown,
  taken: ReadonlySet<Id>,
  isPane: (value: unknown) => value is Id,
): { tabs: Id[]; active: Id | null } {
  const rawTabs = field(value, 'tabs')
  const tabs: Id[] = []
  if (Array.isArray(rawTabs)) {
    for (const tab of rawTabs) {
      if (tabs.length >= MAX_TABS_PER_GROUP) break
      if (isPane(tab) && !taken.has(tab) && !tabs.includes(tab)) tabs.push(tab)
    }
  }
  const active = field(value, 'active')
  // A showing tab that did not survive hands over to the first that did.
  return { tabs, active: isPane(active) && tabs.includes(active) ? active : (tabs[0] ?? null) }
}

/**
 * A layout read back from disk, made valid: only panes `isPane` knows, each open once, the
 * anchor first in the first group, kinds gathered, and a ratio inside its range. Storage from
 * another build cannot break a surface.
 */
export function sanitizePaneLayout<Id extends string>(
  value: unknown,
  policy: PanePolicy<Id>,
  isPane: (value: unknown) => value is Id,
): PaneLayout<Id> {
  const stored = sanitizeGroup(field(value, 'primary'), new Set<Id>(), isPane)
  const primaryTabs = gatherKinds(
    [policy.anchor, ...stored.tabs.filter((tab) => tab !== policy.anchor)],
    policy.kindOf,
  )
  const primary: PaneGroup<Id> = { tabs: primaryTabs, active: stored.active ?? policy.anchor }
  const second = sanitizeGroup(field(value, 'secondary'), new Set(primaryTabs), isPane)
  const secondTabs = gatherKinds(second.tabs, policy.kindOf)
  const first = secondTabs[0]
  const secondary: PaneGroup<Id> | null =
    first === undefined ? null : { tabs: secondTabs, active: second.active ?? first }
  const ratio = field(value, 'splitRatio')
  return {
    primary,
    secondary,
    focused:
      secondary !== null && field(value, 'focused') === 'secondary' ? 'secondary' : 'primary',
    splitRatio: typeof ratio === 'number' ? clampSplitRatio(ratio) : SPLIT_DEFAULT_RATIO,
    direction: field(value, 'direction') === 'column' ? 'column' : 'row',
  }
}

/**
 * The layout with some panes renamed in place: the same tabs in the same order, the same active
 * tab, under new ids. `rename` returns the new id, or the old one to keep it. The same layout
 * comes back when nothing was renamed.
 */
export function retargetPanes<Id extends string>(
  layout: PaneLayout<Id>,
  rename: (pane: Id) => Id,
): PaneLayout<Id> {
  let changed = false
  const group = (from: PaneGroup<Id>): PaneGroup<Id> => {
    const tabs = from.tabs.map(rename)
    if (tabs.every((tab, index) => tab === from.tabs[index])) return from
    changed = true
    return { tabs, active: rename(from.active) }
  }
  const primary = group(layout.primary)
  const secondary = layout.secondary === null ? null : group(layout.secondary)
  return changed ? { ...layout, primary, secondary } : layout
}

export interface PaneLayoutMemory<Id extends string = string> {
  readonly layouts: Readonly<Record<string, PaneLayout<Id>>>
  /** Keys from the least to the most recently arranged; the cap drops from the front. */
  readonly recent: ReadonlyArray<string>
}

/** A surface's layout, or the fallback. `hasOwn` because a key is whatever the URL says. */
export function paneLayoutOf<Id extends string>(
  layouts: Readonly<Record<string, PaneLayout<Id>>>,
  key: string,
  fallback: PaneLayout<Id>,
): PaneLayout<Id> {
  return Object.hasOwn(layouts, key) ? (layouts[key] ?? fallback) : fallback
}

/** Stores one surface's layout as the newest, forgetting the oldest past `max`. */
export function rememberPaneLayout<Id extends string>(
  memory: PaneLayoutMemory<Id>,
  key: string,
  layout: PaneLayout<Id>,
  max: number,
  fallback: PaneLayout<Id>,
): PaneLayoutMemory<Id> {
  const recent = [...memory.recent.filter((id) => id !== key), key]
  const kept = recent.slice(Math.max(0, recent.length - max))
  // `fromEntries` defines own properties, where assigning `__proto__` would not.
  const layouts = Object.fromEntries(
    kept.map((id) => [id, id === key ? layout : paneLayoutOf(memory.layouts, id, fallback)]),
  )
  return { layouts, recent: kept }
}

/** A saved memory made valid: each layout repaired, the order list matched to what is kept. */
export function sanitizePaneLayoutMemory<Id extends string>(
  persisted: unknown,
  max: number,
  sanitize: (value: unknown) => PaneLayout<Id>,
): PaneLayoutMemory<Id> {
  const rawLayouts = field(persisted, 'layouts')
  const rawRecent = field(persisted, 'recent')
  const layouts: Record<string, PaneLayout<Id>> = rawLayouts !== null &&
  typeof rawLayouts === 'object'
    ? Object.fromEntries(Object.entries(rawLayouts).map(([key, layout]) => [key, sanitize(layout)]))
    : {}
  const ordered: string[] = []
  if (Array.isArray(rawRecent)) {
    for (const id of rawRecent) {
      if (typeof id === 'string' && Object.hasOwn(layouts, id) && !ordered.includes(id)) {
        ordered.push(id)
      }
    }
  }
  // A layout the order list lost is the oldest, not gone.
  const recent = [...Object.keys(layouts).filter((id) => !ordered.includes(id)), ...ordered]
  const kept = recent.slice(Math.max(0, recent.length - max))
  const entries: Array<[string, PaneLayout<Id>]> = []
  for (const id of kept) {
    const layout = layouts[id]
    if (layout !== undefined) entries.push([id, layout])
  }
  return { layouts: Object.fromEntries(entries), recent: kept }
}

/** A one-shot request to bring something into view inside a pane: a stage group, a file. */
export interface PaneReveal<Id extends string = string> {
  /** The surface it is for: a run id, or a workspace key. */
  readonly scope: string
  readonly pane: Id
  readonly target: string
  readonly nonce: number
}
