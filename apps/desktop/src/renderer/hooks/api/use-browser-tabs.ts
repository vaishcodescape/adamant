import { useCallback, useEffect, useEffectEvent, useState } from 'react'
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import {
  type AdamantApi,
  type BrowserTab,
  type BrowserTabBounds,
  type BrowserTabCommand,
  type BrowserTabOpened,
} from '@adamant/desktop-contract'
import { bridgeMessage, desktopBridge } from '@/lib/api/data-client'
import { browserMutationKeys, browserQueryKeys } from '@/lib/query-keys/browser'

const NO_TABS: BrowserTab[] = []

/**
 * The bridge, when it carries the browser. Null in a plain browser tab, and under a preload
 * built before the browser existed, where calling a missing method would throw.
 */
function browserBridge(): AdamantApi | null {
  const bridge = desktopBridge()
  if (bridge === null) return null
  const methods: Partial<AdamantApi> = bridge
  return typeof methods.listBrowserTabs === 'function' ? bridge : null
}

/** Whether browser tabs exist at all: they are views in the desktop app's main process. */
export function browserAvailable(): boolean {
  return browserBridge() !== null
}

// `async` so a missing bridge rejects the mutation instead of throwing out of `mutationFn`.
async function requireBridge(): Promise<AdamantApi> {
  const bridge = browserBridge()
  if (bridge === null) throw new Error('Browser tabs are available in the desktop app.')
  return bridge
}

/** Main's sentence without the prefix Electron puts before it. */
async function fromMain<T>(call: Promise<T>, fallback: string): Promise<T> {
  try {
    return await call
  } catch (err) {
    throw new Error(bridgeMessage(err, fallback), { cause: err })
  }
}

function putTab(queryClient: QueryClient, tab: BrowserTab): void {
  queryClient.setQueryData<BrowserTab[]>(browserQueryKeys.tabs(), (tabs) => {
    const current = tabs ?? NO_TABS
    return current.some((entry) => entry.id === tab.id)
      ? current.map((entry) => (entry.id === tab.id ? tab : entry))
      : [...current, tab]
  })
}

interface TabFeed {
  readonly queryClient: QueryClient
  readonly stop: () => void
  listeners: number
}

let feed: TabFeed | null = null

/**
 * Main pushes the whole tab list whenever a tab changes. However many panes and panels are
 * mounted, one listener writes it to the cache; the last one to unmount takes it down.
 */
function retainTabFeed(queryClient: QueryClient): () => void {
  const bridge = browserBridge()
  if (bridge === null) return () => {}
  if (feed === null || feed.queryClient !== queryClient) {
    feed?.stop()
    feed = {
      queryClient,
      stop: bridge.onBrowserTabsChanged((tabs) => {
        queryClient.setQueryData(browserQueryKeys.tabs(), tabs)
      }),
      listeners: 0,
    }
    // Whatever changed while nobody was listening is read again.
    void queryClient.invalidateQueries({ queryKey: browserQueryKeys.tabs() })
  }
  const retained = feed
  retained.listeners += 1
  return () => {
    retained.listeners -= 1
    if (retained.listeners > 0 || feed !== retained) return
    retained.stop()
    feed = null
  }
}

/**
 * This window's browser tabs, oldest first, kept current by main. Empty outside the desktop
 * app. A tab is only ever named by its `id`; the page itself is never reachable from here.
 */
export function useBrowserTabs() {
  const queryClient = useQueryClient()
  useEffect(() => retainTabFeed(queryClient), [queryClient])
  return useQuery<BrowserTab[]>({
    queryKey: browserQueryKeys.tabs(),
    queryFn: () => {
      const bridge = browserBridge()
      if (bridge === null) return NO_TABS
      return fromMain(bridge.listBrowserTabs(), 'Could not load browser tabs.')
    },
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  })
}

/**
 * Opens a tab. Pass a URL or a host (`https://github.com/acme/eval/pull/12`, `localhost:3000`)
 * or null for an empty tab. Main refuses anything that is not http or https, and refuses a tab
 * past the limit; the error's message says which.
 */
export function useBrowserTabCreate() {
  const queryClient = useQueryClient()
  return useMutation<BrowserTab, Error, string | null>({
    mutationKey: browserMutationKeys.createTab(),
    mutationFn: async (address) =>
      fromMain((await requireBridge()).createBrowserTab(address), 'Could not open a browser tab.'),
    onSuccess: (tab) => putTab(queryClient, tab),
  })
}

export function useBrowserTabClose() {
  const queryClient = useQueryClient()
  return useMutation<void, Error, string>({
    mutationKey: browserMutationKeys.closeTab(),
    mutationFn: async (tabId) =>
      fromMain((await requireBridge()).closeBrowserTab(tabId), 'Could not close the tab.'),
    onSuccess: (_result, tabId) => {
      queryClient.setQueryData<BrowserTab[]>(browserQueryKeys.tabs(), (tabs) =>
        (tabs ?? NO_TABS).filter((tab) => tab.id !== tabId),
      )
    },
  })
}

/** Loads what was typed in a tab's address field. Main decides whether it is an address. */
export function useBrowserTabNavigate() {
  const queryClient = useQueryClient()
  return useMutation<BrowserTab, Error, { readonly tabId: string; readonly address: string }>({
    mutationKey: browserMutationKeys.navigateTab(),
    mutationFn: async ({ tabId, address }) =>
      fromMain(
        (await requireBridge()).navigateBrowserTab(tabId, address),
        'Could not open that address.',
      ),
    onSuccess: (tab) => putTab(queryClient, tab),
  })
}

/** Back, forward, reload and stop. The result arrives as a change to the tab list. */
export function useBrowserTabCommand(): (tabId: string, command: BrowserTabCommand) => void {
  const { mutate } = useMutation<
    void,
    Error,
    { readonly tabId: string; readonly command: BrowserTabCommand }
  >({
    mutationKey: browserMutationKeys.commandTab(),
    mutationFn: async ({ tabId, command }) =>
      fromMain((await requireBridge()).commandBrowserTab(tabId, command), 'That did not work.'),
  })
  return useCallback((tabId, command) => mutate({ tabId, command }), [mutate])
}

/** Which pane last put each tab's page on screen, so a pane that lost a tab cannot hide it. */
const presenters = new Map<string, symbol>()

/**
 * Tells main where a tab's page is drawn; null hides it. It is sent on every frame of a resize,
 * so nothing about a call is kept once it has gone out.
 *
 * When a tab is handed from one pane to another, the old pane unmounts after the new one has
 * drawn the page. Each mounted pane therefore sends under its own token, and a "hide" from a
 * pane that no longer holds the tab is dropped.
 */
export function useBrowserTabPresenter(tabId: string): (bounds: BrowserTabBounds | null) => void {
  const [pane] = useState(() => Symbol('browser pane'))
  // The tab travels with each call: a parting "hide" must name the tab it was drawn for, not
  // whichever tab the pane has been given since.
  const { mutate } = useMutation<
    void,
    Error,
    { readonly tabId: string; readonly bounds: BrowserTabBounds | null }
  >({
    mutationKey: browserMutationKeys.setTabBounds(),
    mutationFn: async (target) => {
      await browserBridge()?.setBrowserTabBounds(target.tabId, target.bounds)
    },
    gcTime: 0,
    retry: false,
  })
  return useCallback(
    (bounds) => {
      if (bounds !== null) presenters.set(tabId, pane)
      else if (presenters.get(tabId) !== pane) return
      else presenters.delete(tabId)
      mutate({ tabId, bounds })
    },
    [tabId, pane, mutate],
  )
}

/** Asks main for a still of a tab's page, as a `data:` URL main encoded. Null when there is none. */
export function useBrowserTabCapture(): (tabId: string) => Promise<string | null> {
  const { mutateAsync } = useMutation<string | null, Error, string>({
    mutationKey: browserMutationKeys.captureTab(),
    mutationFn: async (tabId) => (await browserBridge()?.captureBrowserTab(tabId)) ?? null,
    gcTime: 0,
    retry: false,
  })
  return mutateAsync
}

/**
 * Calls back when a page opens a link in a new tab (`target="_blank"`, `window.open`). Main has
 * already created the tab and it is in `useBrowserTabs()`; mount this once where tabs are
 * shown and open `tabId` there, in front when `foreground` is true.
 */
export function useBrowserTabOpened(onOpened: (opened: BrowserTabOpened) => void): void {
  const notify = useEffectEvent(onOpened)
  useEffect(() => {
    const bridge = browserBridge()
    if (bridge === null) return
    return bridge.onBrowserTabOpened((opened) => notify(opened))
  }, [])
}
