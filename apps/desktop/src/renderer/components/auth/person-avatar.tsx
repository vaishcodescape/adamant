import { type CSSProperties, type ReactNode } from 'react'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { accentColorFor } from '@/lib/auth/accent-color'
import { computeInitials } from '@/lib/auth/compute-initials'

/**
 * The one picture of a person in the app: their picture, else their initials on the colour
 * hashed from their id. Every surface prints the name beside it, so the picture is decoration.
 */
export function PersonAvatar(props: {
  readonly userId: string | null
  readonly name: string
  readonly avatarUrl: string | null
  readonly size: 'xs' | 'sm' | 'default' | 'lg'
}): ReactNode {
  const initials = computeInitials(props.name, '')
  return (
    <Avatar size={props.size} data-testid="person-avatar">
      {props.avatarUrl === null ? null : <AvatarImage src={props.avatarUrl} alt="" />}
      <AvatarFallback
        style={{ '--swatch': accentColorFor(props.userId ?? props.name) } as CSSProperties}
        className="bg-[var(--swatch)] font-semibold text-neutral-950"
      >
        {props.size === 'xs' ? initials.slice(0, 1) : initials}
      </AvatarFallback>
    </Avatar>
  )
}
