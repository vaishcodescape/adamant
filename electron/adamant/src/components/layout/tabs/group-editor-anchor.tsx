// Stands in for traycer clients/gui-app/src/components/layout/tabs/group-editor-anchor.tsx (MIT).
// The group editor is dropped: a repository's name and colour are derived, never edited. The
// anchor renders its child and does not open a dialog.
import { type ReactNode } from 'react'
import { type TabGroup } from '@/stores/tabs/tab-groups'

export function GroupEditorAnchor(props: {
  readonly groupId: string
  readonly group: TabGroup
  readonly onClose: (groupId: string) => void
  readonly opensOnEnter: boolean
  readonly children: ReactNode
}): ReactNode {
  void props.groupId
  void props.group
  void props.onClose
  void props.opensOnEnter
  return props.children
}
