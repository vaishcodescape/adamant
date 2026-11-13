import { useNavigate } from '@tanstack/react-router'
import { navigateToTabIntent, workspaceTabIntent } from '@/lib/tab-navigation'
import { workspaceKeyOf } from '@/stores/workspace-view/workspace-panes'

/** Opens a folder or worktree in its workspace tab. Main checks the folder when the tab mounts. */
export function useOpenWorkspace(): (path: string) => void {
  const navigate = useNavigate()
  return (path) =>
    navigateToTabIntent(navigate, workspaceTabIntent(workspaceKeyOf(path)), undefined)
}
