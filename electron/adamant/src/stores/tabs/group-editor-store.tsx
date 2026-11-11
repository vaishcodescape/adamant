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
