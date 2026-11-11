import { alwaysAvailable } from '@/lib/settings/settings-availability'
import { defineSettingsSection } from '@/lib/settings-search/settings-definitions'

/**
 * Settings ▸ Layout: where the app's own chrome sits. Every row is a second view onto the
 * layout store, the same values the tab strip's and the status bar's right-click menus write.
 */
export const LAYOUT = defineSettingsSection('layout', {
  page: {
    availableWhen: alwaysAvailable,
    label: 'Layout',
    description: 'Where the tabs sit, and which readings the status bar and the tab strip show.',
    keywords: ['chrome', 'arrange', 'position', 'customize', 'window'],
  },
  tabs: {
    kind: 'group',
    search: { anchor: 'layout-tabs' },
    label: 'Tabs',
    description: null,
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: ['tab strip', 'tab bar'],
  },
  tabPlacement: {
    kind: 'row',
    group: 'tabs',
    search: { anchor: 'layout-tab-position' },
    label: 'Tab position',
    description: 'Across the top of the window, or as a strip down its left or right side.',
    availableWhen: alwaysAvailable,
    keywords: ['vertical tabs', 'side strip', 'sidebar', 'horizontal', 'top', 'left', 'right'],
  },
  tabOverflow: {
    kind: 'row',
    group: 'tabs',
    search: { anchor: 'layout-tab-overflow' },
    label: 'When tabs do not fit',
    description:
      'Scroll keeps every tab at its full width and scrolls the strip. Shrink narrows the tabs so more of them stay in view.',
    availableWhen: alwaysAvailable,
    keywords: ['scroll', 'shrink', 'overflow', 'narrow', 'too many tabs'],
  },
  homeTab: {
    kind: 'row',
    group: 'tabs',
    search: { anchor: 'layout-home-tab' },
    label: 'Home tab',
    description:
      'Shows Home as the first item of the tab strip. Off: the item, its keyboard shortcut and its command are withdrawn.',
    availableWhen: alwaysAvailable,
    keywords: ['home', 'start page', 'first tab'],
  },
  readings: {
    kind: 'group',
    search: { anchor: 'layout-readings' },
    label: 'Status readings',
    description: 'The two live readings, and whether each sits in the status bar or the tab strip.',
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: ['status bar', 'footer', 'bottom bar', 'readout'],
  },
  usageLimits: {
    kind: 'group',
    search: { anchor: 'layout-usage-limits' },
    label: 'Usage limits',
    description: 'What each coding agent has used of its limits, and the panel that opens from it.',
    breadcrumb: 'Status readings',
    availableWhen: alwaysAvailable,
    keywords: ['rate limits', 'providers', 'tokens', 'gauge', 'hide usage'],
  },
  // Drawn only while the reading is switched on, so they are found through their card.
  usagePlacement: {
    kind: 'row',
    group: 'usageLimits',
    search: { contributesTo: 'usageLimits' },
    label: 'Where it sits',
    description:
      'The status bar runs along the bottom of the window. The tab strip is where the tabs are: beside them on top, or under them at the side.',
    availableWhen: alwaysAvailable,
    keywords: ['usage limits position', 'move usage to tab strip'],
  },
  usageSide: {
    kind: 'row',
    group: 'usageLimits',
    search: { contributesTo: 'usageLimits' },
    label: 'End of the status bar',
    description: null,
    availableWhen: alwaysAvailable,
    keywords: ['usage limits side', 'left', 'right'],
  },
  resourceMonitor: {
    kind: 'group',
    search: { anchor: 'layout-resources' },
    label: 'Resources and API',
    description:
      'The app’s own CPU and memory, and whether the Adamant API is answering, with the panels that open from them.',
    breadcrumb: 'Status readings',
    availableWhen: alwaysAvailable,
    keywords: ['cpu', 'memory', 'ram', 'resource monitor', 'api status', 'latency'],
  },
  resourcePlacement: {
    kind: 'row',
    group: 'resourceMonitor',
    search: { contributesTo: 'resourceMonitor' },
    label: 'Where it sits',
    description:
      'The status bar runs along the bottom of the window. The tab strip is where the tabs are: beside them on top, or under them at the side.',
    availableWhen: alwaysAvailable,
    keywords: ['resources position', 'move resources to tab strip'],
  },
  resourceSide: {
    kind: 'row',
    group: 'resourceMonitor',
    search: { contributesTo: 'resourceMonitor' },
    label: 'End of the status bar',
    description: null,
    availableWhen: alwaysAvailable,
    keywords: ['resources side', 'left', 'right'],
  },
  reset: {
    kind: 'group',
    search: { anchor: 'layout-reset' },
    label: 'Reset',
    description: null,
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: ['defaults', 'restore'],
  },
  resetLayout: {
    kind: 'row',
    group: 'reset',
    search: { anchor: 'layout-reset-layout' },
    label: 'Reset layout',
    description:
      'Puts the tabs, the Home tab and both readings back where Adamant ships them. Which providers the status bar lists is not changed.',
    availableWhen: alwaysAvailable,
    keywords: ['reset layout', 'default layout', 'restore defaults'],
  },
})
