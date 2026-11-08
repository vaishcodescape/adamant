/** The app's pages. Routing lives in App.tsx; the sidebar renders these. */
export type NavView = 'dashboard' | 'runs' | 'activity' | 'sandboxes' | 'evidence' | 'settings'

export const PAGE_TITLES: Record<NavView, string> = {
  dashboard: 'Overview',
  runs: 'Runs & diffs',
  activity: 'Activity',
  sandboxes: 'Sandbox',
  evidence: 'Audit log',
  settings: 'Settings',
}
