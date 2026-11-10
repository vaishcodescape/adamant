// Placeholder owned by Yuvansh (UI component library). Same props as the real
// component; his commit replaces it.

export interface CopyButtonProps {
  value: string
  /** What is being copied ("run id"), for the tooltip and screen readers. */
  label: string
  /** Text beside the icon; otherwise icon only. */
  text?: string
  className?: string
}

export function CopyButton({ value, label, text, className = '' }: CopyButtonProps) {
  return (
    <button
      type="button"
      className={className}
      title={`Copy ${label}`}
      aria-label={`Copy ${label}`}
      onClick={() => void navigator.clipboard.writeText(value).catch(() => undefined)}
    >
      {text ?? 'Copy'}
    </button>
  )
}
