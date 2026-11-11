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
