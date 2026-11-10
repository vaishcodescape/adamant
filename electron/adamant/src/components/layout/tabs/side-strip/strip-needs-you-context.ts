// Ported from traycer clients/gui-app/src/components/layout/tabs/side-strip/strip-needs-you-context.ts
// (MIT). Keyed by heal (run id) where Traycer keys by task.
import { createContext, useContext } from 'react'
import { type NeedsYouItem } from '@/stores/notifications/needs-you-items'

const NO_ITEMS: ReadonlyArray<NeedsYouItem> = []

/** What the strip reads from its one needs-you read, split by where it draws. */
export interface StripNeedsYou {
  /** What each heal needs, for its own row. */
  readonly byRun: ReadonlyMap<string, ReadonlyArray<NeedsYouItem>>
  /** The heals that need the person and have no row in the strip: Needs you rows of their own. */
  readonly rowless: ReadonlyArray<NeedsYouItem>
}

export const NO_STRIP_NEEDS_YOU: StripNeedsYou = {
  byRun: new Map(),
  rowless: NO_ITEMS,
}

export const StripNeedsYouContext = createContext(NO_STRIP_NEEDS_YOU)

/** What one heal needs from the person; nothing for a tab that is not a heal. */
export function useStripTaskNeedsYou(runId: string | null): ReadonlyArray<NeedsYouItem> {
  const { byRun } = useContext(StripNeedsYouContext)
  return runId === null ? NO_ITEMS : (byRun.get(runId) ?? NO_ITEMS)
}
