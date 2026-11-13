import { type ReactNode } from 'react'
import { RefreshCw, RotateCcw } from 'lucide-react'
import { type DetectedShell } from '@adamant/desktop-contract'
import { EnvironmentVariablesEditor } from '@/components/settings/controls/environment-variables-editor'
import { ShellArgumentChips } from '@/components/settings/controls/shell-argument-chips'
import { SHELL } from '@/components/settings/panels/shell-settings.definitions'
import { SettingsGroup } from '@/components/settings/settings-group'
import { SettingsPanelShell } from '@/components/settings/settings-panel-shell'
import { SettingsRow } from '@/components/settings/settings-row'
import { useSettingsRowDescriptionId } from '@/components/settings/settings-row-description'
import { AgentSpinningDots } from '@/components/ui/agent-spinning-dots'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { TooltipWrapper } from '@/components/ui/tooltip-wrapper'
import { useDetectedShellsQuery } from '@/hooks/api/use-shells'
import { desktopBridge } from '@/lib/api/data-client'
import { savedShellArgs } from '@/lib/shell/shell-settings'
import { cn } from '@/lib/utils'
import { useSettingsDensity } from '@/providers/settings-density-context'
import { useSettingsStore } from '@/stores/settings/settings-store'

// The select's own values. A shell's id is prefixed, so no id main can mint collides with the
// value that stands for "System default".
const SYSTEM_DEFAULT = 'default'
const SHELL_VALUE_PREFIX = 'shell:'

const NO_SHELLS: ReadonlyArray<DetectedShell> = []

/**
 * Settings ▸ Shell and environment: the shell new terminals start, its startup arguments, and
 * extra environment variables. Everything is saved as it is changed, and applies to terminals
 * opened afterwards; one that is already open keeps what it started with.
 *
 * What is saved for the shell is the `id` main gave it, never a path from this window: main
 * resolves the id against its own detection again when a terminal starts.
 */
export function ShellSettingsPanel(): ReactNode {
  const compact = useSettingsDensity() === 'compact'
  const shellsQuery = useDetectedShellsQuery()
  const shells = shellsQuery.data ?? NO_SHELLS
  const terminalShell = useSettingsStore((state) => state.terminalShell)
  const setTerminalShell = useSettingsStore((state) => state.setTerminalShell)
  const terminalShellArgs = useSettingsStore((state) => state.terminalShellArgs)
  const setTerminalShellArgs = useSettingsStore((state) => state.setTerminalShellArgs)
  const terminalEnv = useSettingsStore((state) => state.terminalEnv)
  const setTerminalEnv = useSettingsStore((state) => state.setTerminalEnv)

  const chosen = terminalShell === null ? null : shells.find((shell) => shell.id === terminalShell)
  // A saved shell main no longer lists: uninstalled since, or saved on another computer.
  const missing = terminalShell !== null && chosen === undefined && shellsQuery.isSuccess
  const systemDefault = shells.find((shell) => shell.isDefault) ?? null
  const effective = terminalShell === null ? systemDefault : (chosen ?? null)
  const programHint = missing
    ? `"${terminalShell}" is no longer on this computer, so a new terminal cannot start. Choose another shell.`
    : shellsQuery.isError
      ? shellsQuery.error.message
      : desktopBridge() === null
        ? 'Looking for shells runs in the desktop app.'
        : undefined

  return (
    <SettingsPanelShell
      title={SHELL.page.label}
      description={SHELL.page.description}
      bodyClassName="overflow-visible rounded-none border-none bg-transparent"
    >
      <div className={cn('flex flex-col', compact ? 'gap-3.5' : 'gap-5')}>
        <SettingsGroup
          group={SHELL.definitions.terminalShell}
          showTitle
          tone="default"
          dataTestId="settings-shell-terminal"
          fill={false}
        >
          <div className={cn('border-b border-border/40', compact ? 'p-3' : 'p-5')}>
            <EffectiveCommandPreview
              program={effective === null ? terminalShell : effective.path}
              args={terminalShellArgs}
            />
          </div>
          <SettingsRow
            row={SHELL.definitions.program}
            hint={programHint}
            controlSpansLine
            control={
              <div className="flex max-w-full items-center gap-2 max-md:w-full">
                <ShellProgramSelect
                  shells={shells}
                  value={terminalShell}
                  missing={missing}
                  systemDefault={systemDefault}
                  onChange={setTerminalShell}
                />
                <TooltipWrapper
                  label="Look for shells again"
                  side="top"
                  sideOffset={undefined}
                  align={undefined}
                >
                  <Button
                    type="button"
                    variant="muted"
                    size="icon-sm"
                    aria-label="Look for shells again"
                    disabled={shellsQuery.isFetching}
                    data-testid="settings-shell-redetect"
                    onClick={() => void shellsQuery.refetch()}
                  >
                    {shellsQuery.isFetching ? (
                      <AgentSpinningDots
                        className={undefined}
                        testId={undefined}
                        variant={undefined}
                      />
                    ) : (
                      <RefreshCw className="size-3.5" />
                    )}
                  </Button>
                </TooltipWrapper>
              </div>
            }
          />
          <SettingsRow
            row={SHELL.definitions.args}
            status={
              terminalShellArgs === null
                ? 'Default: a shell that has a login mode is started in it, so your profile and PATH load. Add an argument to set them yourself.'
                : 'Passed to the shell in this order each time a terminal starts, in place of the defaults. Remove them all to go back to the defaults.'
            }
            control={
              <div className="flex max-w-full flex-col items-end gap-1.5 max-md:items-start">
                <ShellArgumentChips
                  args={terminalShellArgs ?? []}
                  emptyLabel="Default"
                  onAdd={(argument) =>
                    setTerminalShellArgs([...(terminalShellArgs ?? []), argument])
                  }
                  onRemove={(index) =>
                    setTerminalShellArgs(
                      savedShellArgs(
                        (terminalShellArgs ?? []).filter((_argument, at) => at !== index),
                      ),
                    )
                  }
                />
                <button
                  type="button"
                  disabled={terminalShellArgs === null}
                  data-testid="settings-shell-restore-arguments"
                  onClick={() => setTerminalShellArgs(null)}
                  className="inline-flex items-center gap-1 rounded-sm text-ui-xs text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 disabled:pointer-events-none disabled:opacity-50"
                >
                  <RotateCcw className="size-3" aria-hidden />
                  Restore default arguments
                </button>
              </div>
            }
          />
        </SettingsGroup>

        <SettingsGroup
          group={SHELL.definitions.environment}
          showTitle
          tone="default"
          dataTestId="settings-shell-environment-group"
          fill={false}
        >
          <div
            className={cn(
              'border-b border-border/40 bg-foreground/3 text-ui-xs text-muted-foreground',
              compact ? 'px-4 py-2.5' : 'px-5 py-3',
            )}
          >
            <p className="max-w-[72ch] text-pretty">
              Added to the environment every new terminal starts with. Your shell profile runs after
              that, so a variable it sets itself keeps the profile’s value. Values are saved as
              plain text in Adamant’s settings on this computer: keep secrets in your shell profile.
            </p>
          </div>
          <div className={compact ? 'p-4' : 'p-5'}>
            <EnvironmentVariablesEditor environment={terminalEnv} onChange={setTerminalEnv} />
          </div>
        </SettingsGroup>
        <p className="px-1 text-ui-xs text-muted-foreground">
          Changes apply to terminals opened from now on. A terminal that is already open keeps the
          shell and the environment it started with.
        </p>
      </div>
    </SettingsPanelShell>
  )
}

/**
 * What every new terminal runs, in the terminal's own colours: the program, then its arguments.
 * Without a detected shell there is no path to print, so it says whose shell it will be.
 */
function EffectiveCommandPreview(props: {
  readonly program: string | null
  readonly args: ReadonlyArray<string> | null
}): ReactNode {
  return (
    <div
      className="w-full overflow-hidden rounded-md border border-border bg-background font-mono text-code-sm text-foreground"
      role="group"
      aria-label="Effective shell command"
      data-testid="settings-shell-effective-command"
    >
      <div className="flex items-center gap-1.5 border-b border-border bg-foreground/8 px-3 py-1.5">
        <span className="size-2.5 rounded-full bg-[var(--term-ansi-red)]" />
        <span className="size-2.5 rounded-full bg-[var(--term-ansi-yellow)]" />
        <span className="size-2.5 rounded-full bg-[var(--term-ansi-green)]" />
        <span className="ml-2 font-sans text-ui-xs text-muted-foreground">effective command</span>
      </div>
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 px-3 py-2.5 leading-snug">
        <span className="text-[var(--term-ansi-green)]">❯</span>
        <span className="break-all text-[var(--term-ansi-cyan)]">
          {props.program ?? 'your login shell'}
        </span>
        {props.args === null ? (
          <span className="font-sans text-ui-xs text-muted-foreground">
            with its default arguments
          </span>
        ) : (
          <span className="break-all">{props.args.join(' ')}</span>
        )}
      </div>
    </div>
  )
}

/**
 * The shell picker: "System default", then every shell main detected. A saved shell that is no
 * longer listed stays in the list as itself, marked, so the select shows what is saved and not
 * a default that was never chosen.
 */
function ShellProgramSelect(props: {
  readonly shells: ReadonlyArray<DetectedShell>
  readonly value: string | null
  readonly missing: boolean
  readonly systemDefault: DetectedShell | null
  readonly onChange: (shellId: string | null) => void
}): ReactNode {
  const describedById = useSettingsRowDescriptionId()
  // The saved shell when main does not list it (yet): the select needs an item to show for it.
  const unlisted =
    props.value !== null && !props.shells.some((shell) => shell.id === props.value)
      ? props.value
      : null
  return (
    <Select
      value={props.value === null ? SYSTEM_DEFAULT : `${SHELL_VALUE_PREFIX}${props.value}`}
      onValueChange={(next) => {
        if (next === SYSTEM_DEFAULT) {
          props.onChange(null)
          return
        }
        // Only an id main listed is ever saved.
        const shell = props.shells.find(
          (candidate) => `${SHELL_VALUE_PREFIX}${candidate.id}` === next,
        )
        if (shell !== undefined) props.onChange(shell.id)
      }}
    >
      <SelectTrigger
        aria-label={SHELL.definitions.program.label}
        aria-describedby={describedById}
        className="w-[min(60vw,16rem)] max-md:w-full"
        size="sm"
        data-testid="settings-shell-program"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={SYSTEM_DEFAULT}>
          <span className="flex min-w-0 items-baseline gap-2">
            <span>System default</span>
            {props.systemDefault === null ? null : (
              <span className="truncate text-ui-xs text-muted-foreground">
                {props.systemDefault.label}
              </span>
            )}
          </span>
        </SelectItem>
        {props.shells.map((shell) => (
          <SelectItem key={shell.id} value={`${SHELL_VALUE_PREFIX}${shell.id}`}>
            <span className="flex min-w-0 items-baseline gap-2">
              <span>{shell.label}</span>
              <span className="truncate font-mono text-code-xs text-muted-foreground">
                {shell.path}
              </span>
            </span>
          </SelectItem>
        ))}
        {unlisted === null ? null : (
          <SelectItem value={`${SHELL_VALUE_PREFIX}${unlisted}`} disabled>
            <span className="flex min-w-0 items-baseline gap-2">
              <span>{unlisted}</span>
              {props.missing ? (
                <span className="text-ui-xs text-muted-foreground">not found</span>
              ) : null}
            </span>
          </SelectItem>
        )}
      </SelectContent>
    </Select>
  )
}
