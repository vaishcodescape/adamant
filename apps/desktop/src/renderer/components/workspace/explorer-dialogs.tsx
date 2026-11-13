import { useRef, useState, type FormEvent, type ReactNode } from 'react'
import { toast } from 'sonner'
import { type WorkspaceActions } from '@/components/workspace/use-workspace-actions'
import { Button } from '@/components/ui/button'
import { ConfirmDestructiveDialog } from '@/components/ui/confirm-destructive-dialog'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { bridgeMessage, desktopBridge } from '@/lib/api/data-client'
import { dirtyPathsUnder, discardBuffersUnder, moveBuffers } from '@/lib/editor/editor-session'
import { queryClient } from '@/lib/query-client'
import { filesQueryKeys } from '@/lib/query-keys/files'
import { pathsUnder } from '@/lib/workspace/watch-invalidation'
import { useExplorerStore, type ExplorerRequest } from '@/stores/workspace-view/explorer-store'
import {
  directoryChain,
  parentDirectory,
  pathBaseName,
  workspacePaneKind,
  workspacePaneTarget,
} from '@/stores/workspace-view/workspace-panes'
import {
  useWorkspaceViewStore,
  workspaceLayoutOf,
} from '@/stores/workspace-view/workspace-view-store'

/**
 * The explorer's file operations, with what each one means for the rest of the workspace: a new
 * file opens in the editor, a renamed or moved file keeps its tab and its unsaved edits under
 * the new path, and a deleted one closes its tabs. Main does the disk side and checks every
 * path; the watcher would bring the tree up to date on its own, but each operation also reads
 * the listings it touched right away, so the tree never lags the action that changed it.
 */
export interface ExplorerOperations {
  readonly createFile: (path: string) => Promise<void>
  readonly createFolder: (path: string) => Promise<void>
  readonly move: (from: string, to: string) => Promise<void>
  readonly trash: (path: string) => Promise<void>
}

function requireBridge() {
  const bridge = desktopBridge()
  if (bridge === null) throw new Error('Files can be changed in the desktop app.')
  return bridge
}

function refreshAround(folder: string, paths: ReadonlyArray<string>): void {
  const directories = new Set(paths.map((path) => parentDirectory(path) ?? ''))
  for (const directory of directories) {
    void queryClient.invalidateQueries({
      queryKey: filesQueryKeys.directory(folder, directory),
      exact: true,
    })
  }
  void queryClient.invalidateQueries({ queryKey: filesQueryKeys.status(folder) })
}

export function explorerOperations(
  workspaceKey: string,
  folder: string,
  actions: WorkspaceActions,
): ExplorerOperations {
  const view = useWorkspaceViewStore.getState
  const expandTo = (path: string): void => {
    const parent = parentDirectory(path)
    if (parent !== null) view().expandDirectories(workspaceKey, directoryChain(parent))
  }
  return {
    createFile: async (path) => {
      try {
        const result = await requireBridge().writeWorkspaceFile({
          folder,
          path,
          text: '',
          expectedRevision: null,
        })
        if (result.status === 'conflict') throw new Error('A file with that name is already there.')
      } catch (err) {
        throw new Error(bridgeMessage(err, 'Could not make that file.'), { cause: err })
      }
      refreshAround(folder, [path])
      expandTo(path)
      actions.openFile(path)
    },
    createFolder: async (path) => {
      try {
        await requireBridge().createWorkspaceDirectory(folder, path)
      } catch (err) {
        throw new Error(bridgeMessage(err, 'Could not make that folder.'), { cause: err })
      }
      refreshAround(folder, [path])
      view().expandDirectories(workspaceKey, directoryChain(path))
    },
    move: async (from, to) => {
      try {
        await requireBridge().moveWorkspacePath(folder, from, to)
      } catch (err) {
        throw new Error(bridgeMessage(err, 'Could not move that.'), { cause: err })
      }
      moveBuffers(folder, from, to)
      view().retargetPaths(workspaceKey, from, to)
      refreshAround(folder, [from, to])
      expandTo(to)
    },
    trash: async (path) => {
      try {
        await requireBridge().trashWorkspacePath(folder, path)
      } catch (err) {
        throw new Error(bridgeMessage(err, 'Could not move that to the Trash.'), { cause: err })
      }
      discardBuffersUnder(folder, path)
      const layout = workspaceLayoutOf(view().layouts, workspaceKey)
      const open = [...layout.primary.tabs, ...(layout.secondary?.tabs ?? [])]
      const files = open.filter((pane) => workspacePaneKind(pane) === 'file')
      const gone = new Set(pathsUnder(files.map(workspacePaneTarget), path))
      for (const pane of files) {
        if (gone.has(workspacePaneTarget(pane))) view().closePane(workspaceKey, pane)
      }
      refreshAround(folder, [path])
    },
  }
}

/** The dialogs the explorer's requests open, mounted once by the Files panel. */
export function ExplorerDialogs(props: { readonly operations: ExplorerOperations }): ReactNode {
  const request = useExplorerStore((state) => state.request)
  const dismiss = useExplorerStore((state) => state.dismiss)
  if (request === null) return null
  if (request.kind === 'delete') {
    return <DeleteDialog request={request} operations={props.operations} onDone={dismiss} />
  }
  return (
    <NameDialog
      // A new request starts a fresh field.
      key={`${request.kind}:${'path' in request ? request.path : request.directory}`}
      request={request}
      operations={props.operations}
      onDone={dismiss}
    />
  )
}

const NAME_COPY = {
  'new-file': {
    title: 'New file',
    note: 'A path inside the folder. Folders in it that do not exist yet are made too.',
    action: 'Create file',
  },
  'new-folder': {
    title: 'New folder',
    note: 'A path inside the folder.',
    action: 'Create folder',
  },
  rename: {
    title: 'Rename or move',
    note: 'Change the name, or the folders before it to move it. Open tabs and unsaved edits follow it.',
    action: 'Rename',
  },
} as const

/** The part of a path a rename selects first: the name without its extension. */
function nameRange(path: string): [number, number] {
  const start = path.lastIndexOf('/') + 1
  const dot = path.lastIndexOf('.')
  return [start, dot > start ? dot : path.length]
}

function NameDialog(props: {
  readonly request: Exclude<ExplorerRequest, { kind: 'delete' }>
  readonly operations: ExplorerOperations
  readonly onDone: () => void
}): ReactNode {
  const { request, operations } = props
  const initial =
    request.kind === 'rename'
      ? request.path
      : request.directory === ''
        ? ''
        : `${request.directory}/`
  const [value, setValue] = useState(initial)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const input = useRef<HTMLInputElement | null>(null)
  const copy = NAME_COPY[request.kind]

  // The dialog would focus the field with all of it selected; a rename selects the name and a
  // new entry puts the caret after the folder it goes in, so typing starts in the right place.
  const focusField = (event: Event): void => {
    const field = input.current
    if (field === null) return
    event.preventDefault()
    const [start, end] =
      request.kind === 'rename' ? nameRange(initial) : [initial.length, initial.length]
    field.focus()
    field.setSelectionRange(start, end)
  }

  const path = value.trim().replace(/^\/+|\/+$/g, '')
  const unchanged = request.kind === 'rename' && path === request.path
  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (path.length === 0 || unchanged || pending) return
    setPending(true)
    setError(null)
    try {
      if (request.kind === 'new-file') await operations.createFile(path)
      else if (request.kind === 'new-folder') await operations.createFolder(path)
      else await operations.move(request.path, path)
      props.onDone()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That did not work.')
    } finally {
      setPending(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : props.onDone())}>
      <DialogContent
        className="sm:max-w-md"
        data-testid="explorer-name-dialog"
        onOpenAutoFocus={focusField}
      >
        <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>{copy.title}</DialogTitle>
            <DialogDescription>{copy.note}</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-1.5">
            <Input
              ref={input}
              value={value}
              spellCheck={false}
              aria-label="Path"
              aria-invalid={error !== null}
              data-testid="explorer-name-input"
              className="font-mono text-code-sm"
              onChange={(event) => {
                setValue(event.target.value)
                setError(null)
              }}
            />
            {error !== null ? (
              <p role="alert" className="text-ui-xs text-destructive">
                {error}
              </p>
            ) : null}
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={props.onDone}>
              Cancel
            </Button>
            <Button
              type="submit"
              data-testid="explorer-name-submit"
              disabled={path.length === 0 || unchanged || pending}
            >
              {copy.action}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function DeleteDialog(props: {
  readonly request: Extract<ExplorerRequest, { kind: 'delete' }>
  readonly operations: ExplorerOperations
  readonly onDone: () => void
}): ReactNode {
  const { request } = props
  const [pending, setPending] = useState(false)
  const unsaved = dirtyPathsUnder(request.folder, request.path)
  const name = pathBaseName(request.path)
  const what = request.isDirectory ? `the folder ${name} and everything in it` : name
  const warning =
    unsaved.length === 0
      ? ''
      : ` ${unsaved.length === 1 ? 'One open file has' : `${String(unsaved.length)} open files have`} unsaved edits that will be lost.`
  return (
    <ConfirmDestructiveDialog
      open
      onOpenChange={(open) => {
        if (!open) props.onDone()
      }}
      title={
        request.isDirectory ? 'Move this folder to the Trash?' : 'Move this file to the Trash?'
      }
      description={`This moves ${what} to the system Trash, where it can be restored.${warning}`}
      cascadeSummary={null}
      actionLabel="Move to Trash"
      isPending={pending}
      blockedReason={null}
      onConfirm={() => {
        setPending(true)
        props.operations
          .trash(request.path)
          .then(props.onDone)
          .catch((err: unknown) => {
            toast.error(err instanceof Error ? err.message : 'Could not move that to the Trash.')
            setPending(false)
          })
      }}
    />
  )
}
