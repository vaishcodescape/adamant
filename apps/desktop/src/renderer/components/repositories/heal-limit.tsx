import { type ReactNode } from 'react'
import { Minus, Plus } from 'lucide-react'
import { MAX_HEALS_PER_DAY_LIMIT, type RepositoryHealStatus } from '@adamant/desktop-contract'
import { Button } from '@/components/ui/button'

/** A clock time for a moment within the next day, in the user's locale. */
function clockTime(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
}

/**
 * How much of the daily limit the last 24 hours used, and when the next heal may start once it
 * is reached. Null fields read as nothing to say.
 */
export function healLimitSummary(status: RepositoryHealStatus): {
  readonly usage: string
  readonly reached: string | null
} {
  const usage = `${status.healsLast24h} of ${status.maxHealsPerDay} heals in the last 24 hours`
  return {
    usage,
    reached:
      status.nextHealAt === null
        ? null
        : `Daily limit reached. Next heal after ${clockTime(status.nextHealAt)}`,
  }
}

/** Why a failed check was not healed when the limit stopped it, for a check's badge. */
export function healLimitBadge(status: RepositoryHealStatus | undefined): string | null {
  if (status === undefined || !status.automatic || status.nextHealAt === null) return null
  return `Not healed: daily limit reached until ${clockTime(status.nextHealAt)}`
}

/** The daily limit as a stepper, 1 to the maximum a repository may have. */
export function HealLimitStepper(props: {
  readonly value: number
  readonly disabled: boolean
  readonly onChange: (next: number) => void
}): ReactNode {
  const { value, disabled, onChange } = props
  return (
    <div
      role="group"
      aria-label="Heals per day"
      className="flex items-center gap-1 rounded-md ring-1 ring-border ring-inset"
    >
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label="Fewer heals per day"
        disabled={disabled || value <= 1}
        onClick={() => onChange(value - 1)}
      >
        <Minus />
      </Button>
      <span aria-live="polite" className="min-w-14 text-center text-ui-xs tabular-nums">
        {value} a day
      </span>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label="More heals per day"
        disabled={disabled || value >= MAX_HEALS_PER_DAY_LIMIT}
        onClick={() => onChange(value + 1)}
      >
        <Plus />
      </Button>
    </div>
  )
}
