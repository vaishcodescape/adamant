import { useEffect, useId, useState, type ReactNode } from 'react'
import { CircleCheck, CircleSlash, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { type SweepEntry } from '@adamant/desktop-contract'
import { AgentSpinningDots } from '@/components/ui/agent-spinning-dots'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { SelectAllToggle } from '@/components/ui/select-all-toggle'
import { StartTruncatedText } from '@/components/ui/start-truncated-text'
import {
  useWorktreeSweepMutation,
  useWorktreeSweepQuery,
  type SweepOutcome,
} from '@/hooks/api/use-workspace-files'
import { worktreeBranchLabel } from '@/lib/worktree/worktree-tier'
import {
  groupSweep,
  initialSweepSelection,
  sweepActionLabel,
  sweepOutcomeMessage,
  sweepTargets,
} from '@/lib/worktree/sweep-selection'
import { useWorkspaceSelectionStore } from '@/stores/workspaces/workspace-selection-store'

interface SweepWorktreesDialogProps {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
}

const NO_ENTRIES: ReadonlyArray<SweepEntry> = []

/**
 * "Sweep worktrees…": the worktrees Adamant created that are safe to remove, each with its
 * evidence, ticked; everything else under Kept with the reason. One confirm removes the ticked
 * ones through the usual removal, which checks each again. It never forces and never deletes a
 * branch.
 */
export function SweepWorktreesDialog(props: SweepWorktreesDialogProps): ReactNode {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent
        layout="banded"
        className="flex max-h-[min(85vh,40rem)] w-[min(94vw,36rem)] flex-col sm:max-w-xl"
        data-testid="sweep-worktrees-dialog"
      >
        {/* Mounted only while open, so each opening reads the worktrees afresh. */}
        {props.open ? <SweepBody onDone={() => props.onOpenChange(false)} /> : null}
      </DialogContent>
    </Dialog>
  )
}

function SweepBody(props: { readonly onDone: () => void }): ReactNode {
  const sweep = useWorktreeSweepQuery(true)
  const remove = useWorktreeSweepMutation()
  const entries = sweep.data?.entries ?? NO_ENTRIES
  const { removable, kept } = groupSweep(entries)
  // What the user unticked. Every removable row starts ticked, including ones a re-read adds.
  const [unticked, setUnticked] = useState<ReadonlySet<string>>(new Set())
  const [outcome, setOutcome] = useState<SweepOutcome | null>(null)
  const chosen = new Set([...initialSweepSelection(entries)].filter((path) => !unticked.has(path)))
  const targets = sweepTargets(entries, chosen)
  const allChosen = removable.length > 0 && targets.length === removable.length

  const toggle = (path: string, on: boolean): void => {
    const next = new Set(unticked)
    if (on) next.delete(path)
    else next.add(path)
    setUnticked(next)
  }

  // One press either ticks every removable row or clears them all, so the user can start from
  // nothing and pick the one or two they want gone.
  const toggleAll = (): void => {
    setUnticked(allChosen ? new Set(removable.map((entry) => entry.worktree.path)) : new Set())
  }
  const canToggleAll = removable.length > 0 && !remove.isPending

  // `A` is the shortcut the toggle advertises. A modifier, or focus in a text field, leaves the
  // key to whatever owns it there.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key.toLowerCase() !== 'a' || !canToggleAll) return
      if (event.metaKey || event.ctrlKey || event.altKey || event.repeat) return
      const target = event.target
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable || target.closest('input, textarea, select') !== null)
      ) {
        return
      }
      event.preventDefault()
      toggleAll()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  })

  const confirm = (): void => {
    remove.mutate(targets, {
      onSuccess: (result) => {
        setOutcome(result)
        // A worktree the chip pointed at is gone; the chip falls back to the checkout.
        const selection = useWorkspaceSelectionStore.getState()
        if (
          selection.mode === 'existing-worktree' &&
          selection.worktreePath !== null &&
          result.removed.includes(selection.worktreePath)
        ) {
          selection.setMode('local')
        }
        if (result.failed.length === 0) {
          toast.success(sweepOutcomeMessage(result))
          props.onDone()
        }
      },
    })
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>Sweep worktrees</DialogTitle>
        <DialogDescription>
          Worktrees Adamant created that are clean and already merged into the default branch, or
          whose folder is gone. Removing one deletes its folder; its branch is kept.
        </DialogDescription>
      </DialogHeader>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-3" data-testid="sweep-body">
        {sweep.isPending ? (
          <p className="flex items-center justify-center gap-2 py-8 text-ui-sm text-muted-foreground">
            <AgentSpinningDots className={undefined} testId={undefined} variant={undefined} />
            Checking worktrees…
          </p>
        ) : sweep.isError ? (
          <div className="flex flex-col items-center gap-2 py-8 text-center">
            <p role="alert" className="text-ui-sm text-destructive">
              {sweep.error.message}
            </p>
            <Button type="button" variant="outline" size="xs" onClick={() => void sweep.refetch()}>
              <RefreshCw data-icon="inline-start" />
              Try again
            </Button>
          </div>
        ) : entries.length === 0 ? (
          <p className="py-8 text-center text-ui-sm text-muted-foreground">
            There are no worktrees besides your folders’ own checkouts.
          </p>
        ) : (
          <div className="flex flex-col gap-4">
            <SweepSection
              title="Safe to remove"
              count={removable.length}
              action={
                removable.length === 0 ? null : (
                  <SelectAllToggle
                    accessibleLabel={
                      allChosen
                        ? 'Untick every removable worktree'
                        : 'Tick every removable worktree'
                    }
                    selectableCount={removable.length}
                    selectedCount={targets.length}
                    disabled={!canToggleAll}
                    testId="sweep-select-all"
                    onToggle={toggleAll}
                    actionLabel={allChosen ? 'Deselect all' : 'Select all'}
                    shortcut="A"
                  />
                )
              }
            >
              {removable.length === 0 ? (
                <p className="px-1 text-ui-xs text-muted-foreground">
                  Nothing is safe to remove right now.
                </p>
              ) : (
                removable.map((entry) => (
                  <SweepRow
                    key={entry.worktree.path}
                    entry={entry}
                    checked={chosen.has(entry.worktree.path)}
                    disabled={remove.isPending}
                    onCheckedChange={(on) => toggle(entry.worktree.path, on)}
                  />
                ))
              )}
            </SweepSection>
            {kept.length === 0 ? null : (
              <SweepSection title="Kept" count={kept.length} action={null}>
                {kept.map((entry) => (
                  <SweepRow
                    key={entry.worktree.path}
                    entry={entry}
                    checked={null}
                    disabled
                    onCheckedChange={() => undefined}
                  />
                ))}
              </SweepSection>
            )}
          </div>
        )}
        {outcome === null || outcome.failed.length === 0 ? null : (
          <div
            role="alert"
            data-testid="sweep-outcome"
            className="mt-4 flex flex-col gap-1 rounded-md bg-destructive/10 px-3 py-2 text-ui-xs text-destructive"
          >
            <p className="font-medium">{sweepOutcomeMessage(outcome)}</p>
            {outcome.failed.map((failure) => (
              <p key={failure.path} className="wrap-anywhere">
                {failure.path}: {failure.reason}
              </p>
            ))}
          </div>
        )}
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" size="sm" onClick={props.onDone}>
          {outcome === null ? 'Cancel' : 'Close'}
        </Button>
        <Button
          type="button"
          variant="destructive"
          size="sm"
          disabled={targets.length === 0 || remove.isPending || sweep.isFetching}
          data-testid="sweep-confirm"
          onClick={confirm}
        >
          {remove.isPending ? (
            <AgentSpinningDots className={undefined} testId={undefined} variant={undefined} />
          ) : null}
          {sweepActionLabel(targets.length)}
        </Button>
      </DialogFooter>
    </>
  )
}

function SweepSection(props: {
  readonly title: string
  readonly count: number
  /** A bulk control for the section, shown at the end of its heading. */
  readonly action: ReactNode
  readonly children: ReactNode
}): ReactNode {
  return (
    <section className="flex flex-col gap-1">
      <div className="flex min-h-7 items-center justify-between gap-2">
        <h3 className="flex items-baseline gap-2 px-1 text-ui-xs font-medium text-muted-foreground">
          {props.title}
          <span className="font-normal tabular-nums">{props.count}</span>
        </h3>
        {props.action}
      </div>
      <div className="flex flex-col gap-0.5">{props.children}</div>
    </section>
  )
}

/** One worktree: a tick box for a removable one, and the evidence or the reason it stays. */
function SweepRow(props: {
  readonly entry: SweepEntry
  /** Null for a kept row, which has no box to tick. */
  readonly checked: boolean | null
  readonly disabled: boolean
  readonly onCheckedChange: (checked: boolean) => void
}): ReactNode {
  const { entry, checked } = props
  const id = useId()
  return (
    <div
      data-testid="sweep-row"
      data-removable={entry.removable ? 'true' : 'false'}
      className="flex items-start gap-2.5 rounded-md px-1 py-1.5 hover:bg-foreground/3"
    >
      <span className="flex size-5 shrink-0 items-center justify-center pt-0.5">
        {checked === null ? (
          <CircleSlash aria-hidden className="size-3.5 text-muted-foreground" />
        ) : (
          <Checkbox
            id={id}
            checked={checked}
            disabled={props.disabled}
            onCheckedChange={(value) => props.onCheckedChange(value === true)}
            aria-label={`Remove ${worktreeBranchLabel(entry.worktree)}`}
          />
        )}
      </span>
      {/* `option` weight: the box carries the emphasis, the text is evidence to read. */}
      <Label
        htmlFor={checked === null ? undefined : id}
        variant="option"
        className="flex min-w-0 flex-1 flex-col items-stretch gap-0 leading-normal"
      >
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="truncate font-mono text-ui-sm">
            {worktreeBranchLabel(entry.worktree)}
          </span>
          <span className="shrink-0 text-ui-xs text-muted-foreground">{entry.workspaceName}</span>
        </span>
        <span className="flex items-start gap-1 text-ui-xs text-pretty text-muted-foreground">
          {entry.removable ? (
            <CircleCheck aria-hidden className="mt-px size-3 shrink-0 text-success" />
          ) : null}
          {entry.reason}
        </span>
        <StartTruncatedText className="block text-ui-xs text-muted-foreground/80">
          {entry.worktree.path}
        </StartTruncatedText>
      </Label>
    </div>
  )
}
