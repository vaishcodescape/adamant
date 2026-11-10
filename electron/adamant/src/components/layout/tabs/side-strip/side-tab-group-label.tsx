// Ported from traycer clients/gui-app/src/components/layout/tabs/side-strip/side-tab-group-label.tsx (MIT)
import { type ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { type TabGroup } from '@/stores/tabs/tab-groups'
import { GroupEditorAnchor } from '../group-editor-anchor'
import { SIDE_TAB_GROUP_LABEL_CLASS, SIDE_TAB_GROUP_NAME_CLASS } from './side-strip-tokens'

/**
 * A repository group's name in the Activity view. The name and colour are
 * derived, so this is not a control: the sections do the folding, and there
 * is no editor.
 */
export function SideTabGroupLabel(props: {
  readonly groupId: string
  readonly group: TabGroup
  readonly onClose: (groupId: string) => void
}): ReactNode {
  const { groupId, group } = props
  return (
    <GroupEditorAnchor groupId={groupId} group={group} onClose={props.onClose} opensOnEnter={false}>
      <div
        data-testid={`side-tab-group-label-${groupId}`}
        className={cn(SIDE_TAB_GROUP_LABEL_CLASS, 'w-full rounded-lg text-start')}
      >
        {group.name ? (
          <span
            data-testid="side-tab-group-name"
            className={cn(SIDE_TAB_GROUP_NAME_CLASS, 'min-w-0 truncate')}
          >
            {group.name}
          </span>
        ) : null}
      </div>
    </GroupEditorAnchor>
  )
}
