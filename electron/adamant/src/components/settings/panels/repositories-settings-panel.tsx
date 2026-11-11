import { useEffect, useState, type ReactNode } from 'react'
import { ExternalLink, FolderGit2, GitBranch, RefreshCw } from 'lucide-react'
import { type Repository } from '@adamant/shared'
import { REPOSITORIES } from '@/components/settings/panels/repositories-settings.definitions'
import { SettingsGroup } from '@/components/settings/settings-group'
import { SettingsPanelShell } from '@/components/settings/settings-panel-shell'
import { SettingsRow } from '@/components/settings/settings-row'
import { AgentSpinningDots } from '@/components/ui/agent-spinning-dots'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useDataSource } from '@/hooks/api/use-auth-status'
import {
  SAMPLE_INSTALL_REASON,
  useGithubInstallationCheckMutation,
  useGithubInstallOpenMutation,
  useGithubInstallQuery,
} from '@/hooks/api/use-github'
import { useRepositoriesQuery } from '@/hooks/api/use-runs'
import { parseRepositorySlug } from '@/lib/github/repository-slug'
import { cn } from '@/lib/utils'
import { useSettingsDensity } from '@/providers/settings-density-context'

const NO_REPOSITORIES: ReadonlyArray<Repository> = []

/**
 * Settings ▸ Repositories: whether the Adamant GitHub App is installed, the way to install it,
 * and the repositories it is installed on. The install happens on GitHub, in the browser; this
 * page opens it and reads back what the Adamant API knows.
 */
export function RepositoriesSettingsPanel(): ReactNode {
  const compact = useSettingsDensity() === 'compact'
  const source = useDataSource()
  const sample = source === 'demo'
  const repositoriesQuery = useRepositoriesQuery()
  const install = useGithubInstallQuery()
  const openInstall = useGithubInstallOpenMutation()
  const repositories = repositoriesQuery.data ?? NO_REPOSITORIES
  const refreshing = repositoriesQuery.isFetching || install.isFetching
  const refetchRepositories = repositoriesQuery.refetch
  const refresh = (): void => {
    void refetchRepositories()
    void install.refetch()
  }

  // The install is finished in the browser, so the window coming back to the front is the first
  // moment the list can have changed. Only after an install was opened from here.
  const installOpened = openInstall.isSuccess
  useEffect(() => {
    if (!installOpened) return
    const onFocus = (): void => void refetchRepositories()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [installOpened, refetchRepositories])

  const installBlockedReason = sample
    ? SAMPLE_INSTALL_REASON
    : install.isPending
      ? null
      : install.isError
        ? install.error.message
        : install.data.available
          ? null
          : (install.data.reason ?? 'The GitHub App is not available from this API.')
  const canInstall = !sample && install.data?.available === true

  return (
    <SettingsPanelShell
      title={REPOSITORIES.page.label}
      description={REPOSITORIES.page.description}
      bodyClassName="overflow-visible rounded-none border-none bg-transparent"
    >
      <div className={cn('flex flex-col', compact ? 'gap-3.5' : 'gap-5')}>
        <SettingsGroup
          group={REPOSITORIES.definitions.app}
          showTitle
          tone="default"
          dataTestId="settings-repositories-app"
          fill={false}
        >
          <SettingsRow
            row={REPOSITORIES.definitions.status}
            labelStatus={installationBadge({
              sample,
              settled: repositoriesQuery.isSuccess,
              count: repositories.length,
            })}
            status={
              <InstallationStatus
                sample={sample}
                loading={repositoriesQuery.isPending}
                error={repositoriesQuery.isError ? repositoriesQuery.error.message : null}
                count={repositories.length}
              />
            }
            control={
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={refreshing}
                data-testid="settings-repositories-refresh"
                onClick={refresh}
              >
                {refreshing ? (
                  <AgentSpinningDots className={undefined} testId={undefined} variant={undefined} />
                ) : (
                  <RefreshCw />
                )}
                Refresh
              </Button>
            }
          />
          <SettingsRow
            row={REPOSITORIES.definitions.install}
            labelStatus={
              install.data?.appSlug === null || install.data?.appSlug === undefined ? undefined : (
                <code className="font-mono text-code-xs font-normal text-muted-foreground">
                  {install.data.appSlug}
                </code>
              )
            }
            hint={
              openInstall.isError ? openInstall.error.message : (installBlockedReason ?? undefined)
            }
            control={
              <Button
                type="button"
                size="sm"
                disabled={!canInstall || openInstall.isPending}
                data-testid="settings-repositories-install"
                onClick={() => openInstall.mutate()}
              >
                {openInstall.isPending ? (
                  <AgentSpinningDots className={undefined} testId={undefined} variant={undefined} />
                ) : (
                  <ExternalLink />
                )}
                Install on GitHub
              </Button>
            }
            details={
              installOpened ? (
                <p
                  className="text-ui-xs text-muted-foreground"
                  data-testid="settings-repositories-install-opened"
                >
                  GitHub is open in your browser. When the install is done, come back here: the list
                  below is read again as soon as this window is in front.
                </p>
              ) : null
            }
          />
          <CheckRepositoryRow sample={sample} />
        </SettingsGroup>

        <SettingsGroup
          group={REPOSITORIES.definitions.connected}
          showTitle
          titleStatus={
            repositories.length === 0 ? undefined : (
              <span className="font-normal tabular-nums">{repositories.length}</span>
            )
          }
          tone="default"
          dataTestId="settings-repositories-connected"
          fill={false}
        >
          <ConnectedRepositories
            repositories={repositories}
            loading={repositoriesQuery.isPending}
            error={repositoriesQuery.isError ? repositoriesQuery.error.message : null}
            sample={sample}
            onRetry={() => void refetchRepositories()}
          />
        </SettingsGroup>
      </div>
    </SettingsPanelShell>
  )
}

/**
 * The badge beside "Installation", or null while there is no answer to badge. A function and
 * not a component: the row draws its separator for any element it is handed, even one that
 * renders nothing.
 */
function installationBadge(input: {
  readonly sample: boolean
  readonly settled: boolean
  readonly count: number
}): ReactNode {
  if (input.sample) return <Badge variant="muted">Sample</Badge>
  if (!input.settled) return null
  return input.count > 0 ? (
    <Badge variant="success">Installed</Badge>
  ) : (
    <Badge variant="muted">Not connected</Badge>
  )
}

function InstallationStatus(props: {
  readonly sample: boolean
  readonly loading: boolean
  readonly error: string | null
  readonly count: number
}): ReactNode {
  if (props.sample) {
    return 'The sample session lists sample repositories. They are not installed on GitHub.'
  }
  if (props.loading) return 'Asking the Adamant API…'
  if (props.error !== null) {
    return (
      <span className="text-destructive" data-testid="settings-repositories-status-error">
        {props.error}
      </span>
    )
  }
  if (props.count === 0) {
    return 'The GitHub App is not installed on any repository this account can see. A heal needs one.'
  }
  return (
    <span data-testid="settings-repositories-status-installed">
      Installed on{' '}
      <span className="font-medium text-foreground tabular-nums">
        {props.count} {props.count === 1 ? 'repository' : 'repositories'}
      </span>
      .
    </span>
  )
}

/**
 * Asks about one repository by name. The answer for a repository that is not installed also
 * makes the API read its installations from GitHub again, so this is the way to recover an
 * install whose webhook never arrived.
 */
function CheckRepositoryRow(props: { readonly sample: boolean }): ReactNode {
  const [text, setText] = useState('')
  const [formatError, setFormatError] = useState<string | null>(null)
  const check = useGithubInstallationCheckMutation()
  const asked = check.variables
  const submit = (): void => {
    const slug = parseRepositorySlug(text)
    if (slug === null) {
      setFormatError('Enter a repository as owner/name, or paste its GitHub link.')
      return
    }
    setFormatError(null)
    check.mutate(slug)
  }

  return (
    <SettingsRow
      row={REPOSITORIES.definitions.check}
      hint={
        props.sample
          ? 'The sample session has no API to ask.'
          : (formatError ?? (check.isError ? check.error.message : undefined))
      }
      controlSpansLine
      control={
        <form
          className="flex max-w-full items-center gap-2 max-md:w-full"
          onSubmit={(event) => {
            event.preventDefault()
            submit()
          }}
        >
          <Input
            value={text}
            placeholder="owner/name"
            spellCheck={false}
            disabled={props.sample}
            aria-label="Repository to check"
            aria-invalid={formatError !== null}
            className="w-[min(60vw,14rem)] max-md:w-full"
            font="mono"
            size="sm"
            data-testid="settings-repositories-check-input"
            onChange={(event) => {
              setText(event.target.value)
              setFormatError(null)
            }}
          />
          <Button
            type="submit"
            variant="outline"
            size="sm"
            disabled={props.sample || check.isPending || text.trim().length === 0}
            data-testid="settings-repositories-check"
          >
            {check.isPending ? (
              <AgentSpinningDots className={undefined} testId={undefined} variant={undefined} />
            ) : null}
            Check
          </Button>
        </form>
      }
      details={
        check.isSuccess && asked !== undefined ? (
          check.data === null ? (
            <p
              className="text-ui-sm text-muted-foreground"
              data-testid="settings-repositories-check-missing"
            >
              The GitHub App is not installed on{' '}
              <span className="font-medium text-foreground">
                {asked.owner}/{asked.name}
              </span>
              . The API has asked GitHub again, so check once more in a moment if you have just
              installed it.
            </p>
          ) : (
            <p
              className="text-ui-sm text-muted-foreground"
              data-testid="settings-repositories-check-installed"
            >
              Installed on{' '}
              <span className="font-medium text-foreground">
                {check.data.owner}/{check.data.name}
              </span>
              . Its default branch is{' '}
              <code className="font-mono text-code-xs text-foreground">
                {check.data.defaultBranch}
              </code>
              .
            </p>
          )
        ) : null
      }
    />
  )
}

function ConnectedRepositories(props: {
  readonly repositories: ReadonlyArray<Repository>
  readonly loading: boolean
  readonly error: string | null
  readonly sample: boolean
  readonly onRetry: () => void
}): ReactNode {
  const compact = useSettingsDensity() === 'compact'
  const padding = compact ? 'px-4 py-2.5' : 'px-5 py-4'
  if (props.loading) {
    return <StateMessage spinner>Loading repositories…</StateMessage>
  }
  if (props.error !== null) {
    return (
      <div className="flex flex-col items-center gap-2 px-6 py-8">
        <p role="alert" className="max-w-md text-center text-ui-sm wrap-anywhere text-destructive">
          {props.error}
        </p>
        <Button type="button" variant="outline" size="sm" onClick={props.onRetry}>
          Try again
        </Button>
      </div>
    )
  }
  if (props.repositories.length === 0) {
    return (
      <StateMessage spinner={false}>
        No repositories are connected yet. Install the GitHub App on one to heal its builds.
      </StateMessage>
    )
  }
  return (
    <ul data-testid="settings-repositories-list">
      {props.repositories.map((repository) => (
        <li
          key={repository.id}
          className={cn(
            'flex items-center gap-3 border-b border-border/40 last:border-b-0',
            padding,
          )}
          data-testid="settings-repositories-row"
        >
          <FolderGit2 className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <p className="min-w-0 flex-1 truncate">
            <span className="text-muted-foreground">{repository.owner}/</span>
            <span className="font-medium text-foreground">{repository.name}</span>
          </p>
          <span className="inline-flex max-w-[45%] min-w-0 shrink-0 items-center gap-1 text-ui-xs text-muted-foreground">
            <GitBranch className="size-3 shrink-0" aria-hidden />
            <span className="truncate font-mono">{repository.defaultBranch}</span>
          </span>
          {props.sample ? (
            <Badge variant="muted" size="xs">
              Sample
            </Badge>
          ) : (
            <a
              href={`https://github.com/${encodeURIComponent(repository.owner)}/${encodeURIComponent(repository.name)}`}
              target="_blank"
              rel="noreferrer"
              aria-label={`Open ${repository.owner}/${repository.name} on GitHub`}
              className="shrink-0 rounded-sm text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60"
            >
              <ExternalLink className="size-3.5" aria-hidden />
            </a>
          )}
        </li>
      ))}
    </ul>
  )
}

function StateMessage(props: {
  readonly spinner: boolean
  readonly children: ReactNode
}): ReactNode {
  return (
    <div className="flex items-center justify-center gap-2 px-6 py-8 text-center text-ui-sm text-muted-foreground">
      {props.spinner ? (
        <AgentSpinningDots className={undefined} testId={undefined} variant={undefined} />
      ) : null}
      <span className="max-w-md wrap-anywhere">{props.children}</span>
    </div>
  )
}
