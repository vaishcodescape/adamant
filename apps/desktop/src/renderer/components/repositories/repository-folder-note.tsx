import { type ReactNode } from 'react'
import { FolderOpen } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useOpenRepositoryFolder } from '@/hooks/api/use-repository-github'
import { useWorkspaceAddMutation, workspacesAvailable } from '@/hooks/api/use-workspaces'
import { bridgeMessage } from '@/lib/api/data-client'
import { cn } from '@/lib/utils'

/**
 * Shown while a repository has no folder on this computer. One button finds the clone the user
 * already has, or clones it, and opens it; the second covers a clone in an unusual place.
 */
export function RepositoryFolderNote(props: {
  readonly repositoryId: string
  readonly fullName: string
  readonly layout: 'pane' | 'panel'
}): ReactNode {
  const openFolder = useOpenRepositoryFolder(props.repositoryId)
  const pickFolder = useWorkspaceAddMutation()
  const available = workspacesAvailable()
  const size = props.layout === 'pane' ? 'sm' : 'xs'
  return (
    <div
      data-testid="repository-no-folder"
      className={cn(
        'flex flex-col items-center gap-3 px-4 text-center',
        props.layout === 'pane' ? 'min-h-0 flex-1 justify-center' : 'py-6',
      )}
    >
      <div className="flex max-w-sm flex-col gap-1">
        <p className="text-ui-sm font-medium">Open {props.fullName} on this computer</p>
        <p className="text-ui-xs text-pretty text-muted-foreground">
          {!available
            ? 'Folders are available in the desktop app.'
            : openFolder.isPending
              ? 'Looking for your clone. If there is none, Adamant clones it where you choose; a large repository takes a while.'
              : 'Opens your clone if it is in one of your code folders. Otherwise Adamant asks where to put it, clones it with your GitHub account and opens it.'}
        </p>
        {openFolder.isError ? (
          <p role="alert" className="text-ui-xs text-destructive">
            {bridgeMessage(openFolder.error, 'Could not open the repository.')}
          </p>
        ) : null}
      </div>
      {available ? (
        <div className="flex flex-wrap items-center justify-center gap-2">
          <Button
            type="button"
            size={size}
            disabled={openFolder.isPending}
            data-testid="repository-open-folder"
            onClick={() =>
              openFolder.mutate(undefined, {
                onSuccess: (folder) => {
                  if (folder === null) return
                  toast.success(
                    folder.source === 'cloned'
                      ? `Cloned into ${folder.workspace.path}`
                      : `Opened ${folder.workspace.path}`,
                  )
                },
              })
            }
          >
            <FolderOpen />
            {openFolder.isPending ? 'Opening…' : 'Open folder'}
          </Button>
          <Button
            type="button"
            variant="link"
            size={size}
            disabled={openFolder.isPending || pickFolder.isPending}
            onClick={() =>
              pickFolder.mutate(undefined, { onError: (error) => toast.error(error.message) })
            }
          >
            My clone is somewhere else
          </Button>
        </div>
      ) : null}
    </div>
  )
}
