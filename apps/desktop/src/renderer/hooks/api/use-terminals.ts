import { useEffect } from 'react'
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { type AdamantApi, type DetectedShell, type TerminalInfo } from '@adamant/desktop-contract'
import { bridgeMessage, desktopBridge } from '@/lib/api/data-client'
import { terminalMutationKeys, terminalQueryKeys } from '@/lib/query-keys/terminal'
import { terminalShellSettings } from '@/lib/terminal/shell-settings'
import { useSettingsStore } from '@/stores/settings/settings-store'
import { useTerminalMemoryStore } from '@/stores/terminal/terminal-memory-store'

// A pane resizes its shell as soon as it has measured itself; this is only what the shell
// starts at before any pane has.
const INITIAL_COLS = 80
const INITIAL_ROWS = 24

/** Whether terminals can be reached at all: the shells live in the desktop app's main. */
export function terminalsAvailable(): boolean {
  return desktopBridge() !== null
}

// `async` so a missing bridge rejects the mutation instead of throwing out of `mutationFn`.
async function requireBridge(): Promise<AdamantApi> {
  const bridge = desktopBridge()
  if (bridge === null) throw new Error('Terminals are available in the desktop app.')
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

function setTerminals(queryClient: QueryClient, terminals: TerminalInfo[]): void {
  queryClient.setQueryData(terminalQueryKeys.terminals(), terminals)
  useTerminalMemoryStore.getState().remember(terminals)
}

function putTerminal(queryClient: QueryClient, terminal: TerminalInfo): void {
  const current = queryClient.getQueryData<TerminalInfo[]>(terminalQueryKeys.terminals()) ?? []
  const known = current.some((entry) => entry.id === terminal.id)
  setTerminals(
    queryClient,
    known
      ? current.map((entry) => (entry.id === terminal.id ? terminal : entry))
      : [...current, terminal],
  )
}

// Main pushes the whole list on every change, so one listener serves every component that
// reads it, however many are mounted.
let watchers = 0
let stopWatching: (() => void) | null = null

function watchTerminals(queryClient: QueryClient): () => void {
  const bridge = desktopBridge()
  if (bridge === null) return () => undefined
  watchers += 1
  if (stopWatching === null) {
    stopWatching = bridge.onTerminalsChanged((terminals) => setTerminals(queryClient, terminals))
    // Nothing was listening until now, so a list cached earlier may have missed changes.
    void queryClient.invalidateQueries({ queryKey: terminalQueryKeys.terminals() })
  }
  return () => {
    watchers -= 1
    if (watchers > 0 || stopWatching === null) return
    stopWatching()
    stopWatching = null
  }
}

/**
 * This window's terminals, oldest first, kept current by main: it reports every start, exit,
 * rename and change of folder or foreground program. Outside the desktop app the list is empty.
 */
export function useTerminals() {
  const queryClient = useQueryClient()
  useEffect(() => watchTerminals(queryClient), [queryClient])
  return useQuery<TerminalInfo[]>({
    queryKey: terminalQueryKeys.terminals(),
    queryFn: async () => {
      const bridge = desktopBridge()
      if (bridge === null) return []
      const terminals = await fromMain(bridge.listTerminals(), 'Could not load terminals.')
      useTerminalMemoryStore.getState().remember(terminals)
      return terminals
    },
    // Main's reports keep the list fresh; a refetch on focus could only race them.
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
    retry: false,
  })
}

export interface NewTerminal {
  /** A folder from the workspaces list, one of its worktrees, or null for the home folder. */
  readonly cwd: string | null
  /**
   * Starts a terminal that ended with the last session again under its old id, so whatever
   * still shows that id shows the new shell. Leave it out for a new terminal.
   */
  readonly revive?: { readonly id: string; readonly title: string | null }
}

/**
 * Starts a shell and resolves with its terminal. The shell program, its arguments and the
 * extra environment come from Settings; main picks the program itself and checks the folder.
 */
export function useTerminalCreate() {
  const queryClient = useQueryClient()
  return useMutation<TerminalInfo, Error, NewTerminal>({
    mutationKey: terminalMutationKeys.create(),
    mutationFn: async ({ cwd, revive }) => {
      const bridge = await requireBridge()
      const settings = terminalShellSettings(useSettingsStore.getState())
      return fromMain(
        bridge.createTerminal({
          id: revive?.id ?? null,
          title: revive?.title ?? null,
          cwd,
          shellId: settings.shellId,
          args: settings.args,
          env: settings.env,
          cols: INITIAL_COLS,
          rows: INITIAL_ROWS,
        }),
        'The terminal could not be started.',
      )
    },
    // A list read still in flight was taken before this terminal existed. Answering after it,
    // it would drop the terminal from the list, and the workspace closes tabs for terminals
    // the list does not have, so the new tab would close as it opened.
    onMutate: () => queryClient.cancelQueries({ queryKey: terminalQueryKeys.terminals() }),
    onSuccess: (terminal) => putTerminal(queryClient, terminal),
  })
}

/** Ends a terminal's shell if it is running and removes it from the list. */
export function useTerminalKill() {
  const queryClient = useQueryClient()
  return useMutation<void, Error, string>({
    mutationKey: terminalMutationKeys.kill(),
    mutationFn: async (terminalId) =>
      fromMain((await requireBridge()).killTerminal(terminalId), 'Could not close the terminal.'),
    onSuccess: (_result, terminalId) => {
      // Closed on purpose, so there is nothing to offer to start again.
      useTerminalMemoryStore.getState().forget(terminalId)
      const current = queryClient.getQueryData<TerminalInfo[]>(terminalQueryKeys.terminals())
      if (current === undefined) return
      setTerminals(
        queryClient,
        current.filter((terminal) => terminal.id !== terminalId),
      )
    },
  })
}

/** Starts an exited terminal's shell again, in the folder it was started in. */
export function useTerminalRestart() {
  const queryClient = useQueryClient()
  return useMutation<TerminalInfo, Error, string>({
    mutationKey: terminalMutationKeys.restart(),
    mutationFn: async (terminalId) =>
      fromMain(
        (await requireBridge()).restartTerminal(terminalId),
        'The terminal could not be restarted.',
      ),
    onSuccess: (terminal) => putTerminal(queryClient, terminal),
  })
}

/** Names a terminal. A null or blank title goes back to its folder and program. */
export function useTerminalRename() {
  const queryClient = useQueryClient()
  return useMutation<TerminalInfo, Error, { terminalId: string; title: string | null }>({
    mutationKey: terminalMutationKeys.rename(),
    mutationFn: async ({ terminalId, title }) =>
      fromMain(
        (await requireBridge()).renameTerminal(terminalId, title),
        'Could not rename the terminal.',
      ),
    onSuccess: (terminal) => putTerminal(queryClient, terminal),
  })
}

/** The shell programs main found on this computer, the login shell marked as the default. */
export function useDetectedShells() {
  return useQuery<DetectedShell[]>({
    queryKey: terminalQueryKeys.shells(),
    queryFn: () => desktopBridge()?.listShells() ?? [],
    staleTime: 60_000,
    retry: false,
  })
}
