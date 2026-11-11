import { type ReactNode } from 'react'
import { FolderPlus } from 'lucide-react'
import { toast } from 'sonner'
import { AgentSpinningDots } from '@/components/ui/agent-spinning-dots'
import { Button } from '@/components/ui/button'
import { useWorkspaceAddMutation, workspacesAvailable } from '@/hooks/api/use-workspaces'
import { cn } from '@/lib/utils'

/** A line of muted words in a sidebar panel: "No changes". */
export const PANEL_NOTE_CLASS = 'px-2 py-6 text-center text-ui-sm text-pretty text-muted-foreground'

/**
 * The folder picker as a button, for a workspace view with no folder to show. Adding one hands
 * the new folder to `onAdded`, which opens it.
 */
export function AddFolderButton(props: {
  readonly onAdded: (path: string) => void
  readonly size: 'sm' | 'xs'
}): ReactNode {
  const add = useWorkspaceAddMutation()
  const available = workspacesAvailable()
  return (
    <Button
      type="button"
      variant="outline"
      size={props.size}
      disabled={!available || add.isPending}
      data-testid="workspace-add-folder"
      onClick={() =>
        add.mutate(undefined, {
          onSuccess: (workspace) => {
            if (workspace !== null) props.onAdded(workspace.path)
          },
          onError: (error) => toast.error(error.message),
        })
      }
    >
      {add.isPending ? (
        <AgentSpinningDots className={undefined} testId={undefined} variant="dots" />
      ) : (
        <FolderPlus data-icon="inline-start" />
      )}
      Add a folder
    </Button>
  )
}

/**
 * What a panel or a pane says while there is no folder: the reason, and the way to add one.
 * Outside the desktop app there is no folder picker, so it says that instead.
 */
export function NoFolderNote(props: {
  readonly title: string
  readonly note: string
  readonly onAdded: (path: string) => void
  /** Centred in a pane, or a compact block at the top of a sidebar panel. */
  readonly layout: 'pane' | 'panel'
}): ReactNode {
  const available = workspacesAvailable()
  return (
    <div
      data-testid="workspace-no-folder"
      className={cn(
        'flex flex-col items-center gap-3 px-4 text-center',
        props.layout === 'pane' ? 'min-h-0 flex-1 justify-center' : 'py-6',
      )}
    >
      <div className="flex max-w-sm flex-col gap-1">
        <p className="text-ui-sm font-medium">{props.title}</p>
        <p className="text-ui-xs text-pretty text-muted-foreground">
          {available ? props.note : 'Folders are available in the desktop app.'}
        </p>
      </div>
      {available ? (
        <AddFolderButton onAdded={props.onAdded} size={props.layout === 'pane' ? 'sm' : 'xs'} />
      ) : null}
    </div>
  )
}
