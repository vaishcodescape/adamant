import { type ReactNode } from 'react'
import { type WorkspaceFolder } from '@adamant/desktop-contract'
import { SharingPanel } from '@/components/workspace-shell/sharing-panel'
import { workspaceSummaryMarkdown } from '@/components/workspace-shell/sharing-summary'
import { useWorkspaceStatusQuery } from '@/hooks/api/use-workspace-files'

/**
 * Who can see a local folder's work: only the person at this computer, until it is pushed. The
 * link is the repository's on GitHub, when the folder has one; the summary is its changes.
 */
export function WorkspaceSharingPanel(props: { readonly folder: WorkspaceFolder }): ReactNode {
  const { folder } = props
  const status = useWorkspaceStatusQuery(folder.path)
  const data = status.data
  return (
    <SharingPanel
      testId="workspace"
      viewers={[
        {
          id: 'you',
          name: 'You',
          note: 'The changes here are on this computer only, until you push them.',
          you: true,
        },
      ]}
      link={
        folder.remote === null
          ? null
          : { kind: 'repository', url: `https://github.com/${folder.remote}` }
      }
      noLinkNote="This folder has no GitHub remote to link to."
      summaryOf="the folder’s uncommitted changes"
      summary={
        data === undefined
          ? null
          : () =>
              workspaceSummaryMarkdown({
                name: folder.name,
                branch: folder.branch,
                remote: folder.remote,
                staged: data.staged,
                changed: data.changed,
                untracked: data.untracked,
                truncated: data.truncated,
              })
      }
    />
  )
}
