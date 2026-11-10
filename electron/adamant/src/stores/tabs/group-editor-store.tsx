// Stands in for traycer clients/gui-app/src/stores/tabs/group-editor-store.ts (MIT). The group
// editor is dropped. The scope remains so a group's rows and header stay one tree.
import { createContext, type ReactNode } from 'react'

const GroupEditorScopeContext = createContext<string | null>(null)

export function GroupEditorScope(props: {
  readonly value: string
  readonly children: ReactNode
}): ReactNode {
  return (
    <GroupEditorScopeContext.Provider value={props.value}>
      {props.children}
    </GroupEditorScopeContext.Provider>
  )
}
