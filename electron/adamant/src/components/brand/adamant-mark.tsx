import { type ReactNode } from 'react'
import { cn } from '@/lib/utils'

/**
 * Adamant's mark: a cut diamond. A placeholder drawing until the brand artwork lands (P3); the
 * shape and the one accent facet are what every surface draws from.
 */
export function AdamantMark(props: { readonly className: string | undefined }): ReactNode {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinejoin="round"
      aria-hidden
      className={cn('size-5', props.className)}
    >
      <path d="M12 2.5 21.5 12 12 21.5 2.5 12z" />
      <path d="M7.5 12 12 7.5 16.5 12 12 16.5z" className="fill-current opacity-20" />
      <path d="M12 2.5v5M21.5 12h-5M12 21.5v-5M2.5 12h5" className="opacity-55" />
    </svg>
  )
}
