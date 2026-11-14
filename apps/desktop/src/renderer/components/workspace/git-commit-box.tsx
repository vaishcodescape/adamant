import { useState, type FormEvent, type ReactNode } from 'react'
import { toast } from 'sonner'
import { Check, ChevronDown, GitBranch, GitBranchPlus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { TooltipWrapper } from '@/components/ui/tooltip-wrapper'
import { useCommit, useSwitchBranch, useWorkspaceBranches } from '@/hooks/api/use-workspace-git'
import { formatChordForDisplay } from '@/lib/keybindings/chord'
import { cn } from '@/lib/utils'
import { dirtyPathsIn, useEditorBuffers } from '@/stores/editor/editor-buffers'

const COMMIT_CHORD = formatChordForDisplay('mod+enter')

/**
 * The top of the Changes panel: which branch the folder is on, with a switcher, and a message
 * box that commits what is staged. The draft is kept per folder while the app runs, so moving
 * between panels does not lose it.
 */
export function GitCommitBox(props: {
  readonly folderPath: string
  readonly branch: string | null
  readonly stagedCount: number
}): ReactNode {
  const { folderPath, stagedCount } = props
  const [message, setMessage] = useState(() => drafts.get(folderPath) ?? '')
  const commit = useCommit(folderPath)
  const blocked =
    stagedCount === 0
      ? 'Stage changes to commit them.'
      : message.trim() === ''
        ? 'Write a commit message first.'
        : null

  const submit = (event?: FormEvent): void => {
    event?.preventDefault()
    if (blocked !== null || commit.isPending) return
    commit.mutate(message, {
      onSuccess: (result) => {
        drafts.delete(folderPath)
        setMessage('')
        toast.success(`Committed ${result.commit}`, { description: result.summary })
      },
    })
  }

  return (
    <form
      data-testid="git-commit-box"
      onSubmit={submit}
      className="flex flex-col gap-1.5 px-2 pb-2"
    >
      <BranchSwitcher folderPath={folderPath} branch={props.branch} />
      <Textarea
        value={message}
        rows={2}
        spellCheck
        aria-label="Commit message"
        data-testid="git-commit-message"
        placeholder={`Message (${COMMIT_CHORD} to commit)`}
        className="max-h-40 min-h-14 resize-none text-ui-sm"
        onChange={(event) => {
          setMessage(event.target.value)
          drafts.set(folderPath, event.target.value)
          commit.reset()
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault()
            submit()
          }
        }}
      />
      {commit.error !== null ? (
        <p role="alert" className="text-ui-xs text-pretty text-destructive">
          {commit.error.message}
        </p>
      ) : null}
      <TooltipWrapper label={blocked} side="bottom" sideOffset={4} align="center">
        <Button
          type="submit"
          size="sm"
          data-testid="git-commit-submit"
          aria-disabled={blocked !== null || commit.isPending}
          className={cn((blocked !== null || commit.isPending) && 'opacity-50')}
        >
          <Check data-icon="inline-start" />
          {commit.isPending
            ? 'Committing…'
            : stagedCount === 0
              ? 'Commit'
              : `Commit ${String(stagedCount)} ${stagedCount === 1 ? 'file' : 'files'}`}
        </Button>
      </TooltipWrapper>
    </form>
  )
}

// Drafts outlive the panel (it unmounts when hidden) but not the app.
const drafts = new Map<string, string>()

/**
 * The branch, and a menu to switch to another or start a new one. A switch is refused here while
 * any open file of the folder has unsaved edits: the editor would hold text for a version of the
 * file the new branch may not have. Git refuses on its own when the switch would overwrite
 * uncommitted changes on disk.
 */
function BranchSwitcher(props: {
  readonly folderPath: string
  readonly branch: string | null
}): ReactNode {
  const { folderPath } = props
  const [open, setOpen] = useState(false)
  const [creating, setCreating] = useState(false)
  const branches = useWorkspaceBranches(folderPath, open)
  const switcher = useSwitchBranch(folderPath)
  const unsaved = useEditorBuffers((state) => dirtyPathsIn(state.buffers, folderPath).size)
  const blocked =
    unsaved === 0
      ? null
      : `Save or discard the edits in ${String(unsaved)} open ${unsaved === 1 ? 'file' : 'files'} first.`

  const switchTo = (branch: string, create: boolean): void => {
    switcher.mutate(
      { branch, create },
      {
        onSuccess: () =>
          toast.success(create ? `On new branch ${branch}` : `Switched to ${branch}`),
        onError: (error) => toast.error(error.message),
      },
    )
  }

  return (
    <>
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <TooltipWrapper
          label={blocked ?? 'Switch branch'}
          side="bottom"
          sideOffset={4}
          align="start"
        >
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              data-testid="git-branch-switcher"
              disabled={switcher.isPending}
              className="w-fit max-w-full justify-start font-mono text-code-xs text-muted-foreground"
            >
              <GitBranch data-icon="inline-start" />
              <span className="truncate">{props.branch ?? 'detached HEAD'}</span>
              <ChevronDown data-icon="inline-end" />
            </Button>
          </DropdownMenuTrigger>
        </TooltipWrapper>
        <DropdownMenuContent align="start" className="max-h-80 min-w-56 overflow-y-auto">
          <DropdownMenuLabel>Switch branch</DropdownMenuLabel>
          {blocked !== null ? (
            <p className="px-2 pb-1.5 text-ui-xs text-pretty text-muted-foreground">{blocked}</p>
          ) : null}
          {branches.isError ? (
            <p className="px-2 py-1.5 text-ui-xs text-destructive">{branches.error.message}</p>
          ) : branches.data === undefined ? (
            <p className="px-2 py-1.5 text-ui-xs text-muted-foreground">Reading branches…</p>
          ) : (
            branches.data.branches.map((branch) => (
              <DropdownMenuItem
                key={branch.name}
                disabled={branch.current || blocked !== null}
                data-testid="git-branch-item"
                onSelect={() => switchTo(branch.name, false)}
              >
                <Check aria-hidden className={cn(!branch.current && 'invisible')} />
                <span className="min-w-0 flex-1 truncate font-mono text-code-xs">
                  {branch.name}
                </span>
                {branch.ahead + branch.behind > 0 ? (
                  <span className="shrink-0 text-ui-xs text-muted-foreground tabular-nums">
                    {branch.ahead > 0 ? `↑${String(branch.ahead)}` : ''}
                    {branch.behind > 0 ? ` ↓${String(branch.behind)}` : ''}
                  </span>
                ) : null}
              </DropdownMenuItem>
            ))
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={blocked !== null} onSelect={() => setCreating(true)}>
            <GitBranchPlus aria-hidden />
            New branch from here…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {creating ? (
        <NewBranchDialog
          onCancel={() => setCreating(false)}
          onCreate={(name) => {
            setCreating(false)
            switchTo(name, true)
          }}
        />
      ) : null}
    </>
  )
}

// What git accepts in a branch name, roughly: main checks it exactly before git sees it.
const BRANCH_NAME = /^(?!-)(?!.*\.\.)(?!.*\/\/)(?!.*@\{)[^\s~^:?*[\\]+(?<![./])$/

function NewBranchDialog(props: {
  readonly onCancel: () => void
  readonly onCreate: (name: string) => void
}): ReactNode {
  const [name, setName] = useState('')
  const trimmed = name.trim()
  const valid = BRANCH_NAME.test(trimmed)
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : props.onCancel())}>
      <DialogContent className="sm:max-w-sm">
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault()
            if (valid) props.onCreate(trimmed)
          }}
        >
          <DialogHeader>
            <DialogTitle>New branch</DialogTitle>
            <DialogDescription>
              Starts from the current commit and switches to it. Uncommitted changes come along.
            </DialogDescription>
          </DialogHeader>
          <Input
            autoFocus
            value={name}
            spellCheck={false}
            aria-label="Branch name"
            data-testid="git-new-branch-name"
            placeholder="feature/my-change"
            className="font-mono text-code-sm"
            onChange={(event) => setName(event.target.value)}
          />
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={props.onCancel}>
              Cancel
            </Button>
            <Button type="submit" disabled={!valid} data-testid="git-new-branch-submit">
              Create and switch
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
