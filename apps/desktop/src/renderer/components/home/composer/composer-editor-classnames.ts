import { cn } from '@/lib/utils'

/**
 * The prompt's sizing: one line at rest, growing with its content (the `Textarea` primitive is
 * `field-sizing-content`) up to the ceiling, then scrolling inside. No border or fill of its
 * own, since the card around it draws both. `p-0`, `block` and `md:text-ui` displace what the
 * primitive's form-field defaults set.
 */
export const COMPOSER_EDITOR_CLASSNAME = cn(
  'block max-h-[min(50vh,15rem)] min-h-10 w-full overflow-y-auto p-0',
  'whitespace-pre-wrap wrap-break-word bg-transparent text-ui leading-relaxed text-foreground',
  'placeholder:text-muted-foreground focus:outline-none md:text-ui',
)
