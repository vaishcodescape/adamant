import { type ReactNode } from 'react'

/** One menu option's name with the sentence that says what choosing it does. */
export function MenuOptionBody(props: {
  readonly label: string
  readonly description: string
}): ReactNode {
  return (
    <span className="min-w-0">
      <span className="block leading-5 font-medium text-foreground">{props.label}</span>
      <span className="block leading-5 text-pretty text-muted-foreground">{props.description}</span>
    </span>
  )
}
