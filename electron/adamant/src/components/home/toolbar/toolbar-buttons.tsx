import { type ButtonHTMLAttributes, type ReactNode, type Ref } from 'react'
import { ChevronDown } from 'lucide-react'
import { cn } from '@/lib/utils'

interface ToolbarButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  readonly ref?: Ref<HTMLButtonElement>
}

/**
 * The composer toolbar's chip: flat, with a highlight on hover, focus and while its menu is
 * open. `disabled` and `data-[state=open]` are spelled out rather than left to the call sites,
 * because on a flat button a missing state reads as "nothing happened".
 */
const TOOLBAR_CHIP_CLASS =
  'inline-flex items-center rounded-md text-muted-foreground outline-none transition-[background-color,border-color,color,transform] duration-120 ease-out hover:bg-accent hover:text-foreground focus-visible:bg-accent focus-visible:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 active:scale-97 data-[state=open]:bg-accent data-[state=open]:text-foreground disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent disabled:hover:text-muted-foreground disabled:active:scale-100 motion-reduce:transition-none motion-reduce:active:scale-100'

export function ToolbarPillButton(props: ToolbarButtonProps): ReactNode {
  const { className, children, type, ...rest } = props
  return (
    <button
      type={type ?? 'button'}
      // No `shrink-0`: a chip whose label is long truncates, and it does that by shrinking.
      className={cn(TOOLBAR_CHIP_CLASS, 'h-7 gap-1.5 px-2 text-ui-xs', className)}
      {...rest}
    >
      {children}
    </button>
  )
}

interface ToolbarMenuPillProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  readonly ref?: Ref<HTMLButtonElement>
  readonly icon: ReactNode
  readonly label: string
}

/**
 * A chip that opens a menu or a popover: glyph, label, chevron. It lives here because
 * Repository, Merge mode and Access are the same pill. In a narrow composer the label and chevron go and the glyph sits in a square
 * of the chip's own height, so every collapsed chip is the same box.
 */
export function ToolbarMenuPill(props: ToolbarMenuPillProps): ReactNode {
  const { icon, label, className, ...rest } = props
  return (
    <ToolbarPillButton
      aria-label={label}
      {...rest}
      className={cn(
        'max-w-[min(32cqw,13rem)] min-w-0',
        '@max-lg:size-7 @max-lg:justify-center @max-lg:px-0',
        className,
      )}
    >
      {icon}
      <span className="inline-flex min-w-0 flex-1 items-center gap-1.5 whitespace-nowrap @max-lg:hidden">
        <span className="truncate">{label}</span>
      </span>
      <ChevronDown className="size-3.5 shrink-0 text-muted-foreground @max-lg:hidden" />
    </ToolbarPillButton>
  )
}
