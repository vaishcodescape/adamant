import { type ReactNode } from 'react'
import { useNavigate } from '@tanstack/react-router'
import {
  AlertTriangle,
  ArrowRight,
  ExternalLink,
  Loader2,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Wrench,
} from 'lucide-react'
import { toast } from 'sonner'
import { type DesktopSecurityFinding } from '@adamant/desktop-contract'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import {
  useFixVulnerability,
  useRepositoryVulnerabilities,
  useScanVulnerabilities,
} from '@/hooks/api/use-security'

const SEVERITY_CONFIG: Record<
  DesktopSecurityFinding['severity'],
  { label: string; badgeClass: string; order: number }
> = {
  critical: {
    label: 'Critical',
    badgeClass: 'text-red-400 bg-red-950/50 border-red-800/80',
    order: 1,
  },
  high: {
    label: 'High',
    badgeClass: 'text-orange-400 bg-orange-950/50 border-orange-800/80',
    order: 2,
  },
  moderate: {
    label: 'Moderate',
    badgeClass: 'text-yellow-400 bg-yellow-950/50 border-yellow-800/80',
    order: 3,
  },
  low: {
    label: 'Low',
    badgeClass: 'text-blue-400 bg-blue-950/50 border-blue-800/80',
    order: 4,
  },
}

function SeverityBadge(props: {
  readonly severity: DesktopSecurityFinding['severity']
}): ReactNode {
  const config = SEVERITY_CONFIG[props.severity]
  return (
    <span
      className={`inline-flex items-center px-2 py-0.5 text-xs font-semibold rounded border ${config.badgeClass}`}
    >
      {config.label}
    </span>
  )
}

function StatusBadge(props: {
  readonly status: DesktopSecurityFinding['status']
  readonly runId: string | null
  readonly onOpenHeal?: (runId: string) => void
}): ReactNode {
  if (props.status === 'fixing' && props.runId) {
    const runId = props.runId
    return (
      <button
        type="button"
        onClick={() => props.onOpenHeal?.(runId)}
        className="inline-flex items-center gap-1 px-2 py-0.5 text-xs font-medium rounded border border-amber-700/60 bg-amber-950/40 text-amber-300 hover:bg-amber-900/60 transition-colors"
      >
        <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse" />
        Fixing (view heal)
        <ExternalLink className="w-3 h-3 ml-0.5" />
      </button>
    )
  }

  if (props.status === 'fixed') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 text-xs font-medium rounded border border-emerald-800/60 bg-emerald-950/40 text-emerald-300">
        <ShieldCheck className="w-3 h-3" />
        Fixed
      </span>
    )
  }

  if (props.status === 'ignored') {
    return (
      <span className="inline-flex items-center px-2 py-0.5 text-xs font-medium rounded border border-neutral-800 bg-neutral-900/60 text-neutral-400">
        Ignored
      </span>
    )
  }

  if (props.status === 'scanner_error') {
    return (
      <span className="inline-flex items-center px-2 py-0.5 text-xs font-medium rounded border border-amber-800/60 bg-amber-950/30 text-amber-300">
        Scan incomplete
      </span>
    )
  }

  if (props.status === 'reproduced') {
    return (
      <span className="inline-flex items-center px-2 py-0.5 text-xs font-medium rounded border border-red-800/60 bg-red-950/40 text-red-300">
        Reproduced
      </span>
    )
  }

  return (
    <span className="inline-flex items-center px-2 py-0.5 text-xs font-medium rounded border border-neutral-700 bg-neutral-800/50 text-neutral-300">
      Open
    </span>
  )
}

export function SecuritySection(props: {
  readonly repositoryId: string
  readonly onNavigateHeal?: (runId: string) => void
}): ReactNode {
  const navigate = useNavigate()
  const { data: report, isLoading, error } = useRepositoryVulnerabilities(props.repositoryId)
  const findings = report?.findings ?? []
  const scanning = report?.scan?.status === 'queued' || report?.scan?.status === 'running'
  const fixMutation = useFixVulnerability(props.repositoryId)
  const scanMutation = useScanVulnerabilities(props.repositoryId)

  const handleOpenHeal = (runId: string) => {
    if (props.onNavigateHeal) {
      props.onNavigateHeal(runId)
    } else {
      void navigate({ to: '/heals/$runId', params: { runId } })
    }
  }

  const handleFix = (finding: DesktopSecurityFinding) => {
    const isCode = Boolean(finding.cweId)
    fixMutation.mutate(finding.id, {
      onSuccess: (res) => {
        const title = isCode
          ? `Heal queued to fix ${finding.packageName}`
          : `Heal queued to bump ${finding.packageName}`
        toast.success(title, {
          description: isCode
            ? 'Reproducing the exploit, then patching, in a sealed container.'
            : `Upgrading to ${finding.fixedVersion ?? 'fixed version'} in a sealed container.`,
          action: {
            label: 'View Heal',
            onClick: () => handleOpenHeal(res.runId),
          },
        })
      },
      onError: (err) => {
        toast.error(`Could not start fix: ${err.message}`)
      },
    })
  }

  if (isLoading) {
    return (
      <div className="space-y-3 p-4">
        <div className="flex items-center justify-between pb-2 border-b border-border">
          <Skeleton className="h-6 w-32" />
          <Skeleton className="h-4 w-16" />
        </div>
        <Skeleton className="h-20 w-full rounded-lg" />
        <Skeleton className="h-20 w-full rounded-lg" />
      </div>
    )
  }

  if (error) {
    return (
      <div className="p-4 rounded-lg border border-red-900/40 bg-red-950/20 text-red-300 flex items-start gap-3">
        <AlertTriangle className="w-5 h-5 mt-0.5 shrink-0 text-red-400" />
        <div>
          <h4 className="font-semibold text-sm">Failed to load security findings</h4>
          <p className="text-xs text-red-400/80 mt-1">{error.message}</p>
        </div>
      </div>
    )
  }

  const list = findings ?? []
  const sorted = [...list].sort(
    (a, b) =>
      SEVERITY_CONFIG[a.severity].order - SEVERITY_CONFIG[b.severity].order ||
      a.packageName.localeCompare(b.packageName),
  )

  const activeCount = sorted.filter(
    (f) => f.status === 'open' || f.status === 'fixing' || f.status === 'reproduced',
  ).length
  // `no_lockfile` is a finished scan of a repository with nothing to check, not a failed one: it
  // read "Scan incomplete".
  const noLockfile = report?.scan?.status === 'complete' && report.scan.error === 'no_lockfile'
  const scanFinished = report?.scan?.status === 'complete' && (!report.scan.error || noLockfile)
  const scanErrored = sorted.some((finding) => finding.status === 'scanner_error')
  const corner = scanning
    ? 'Scanning…'
    : !scanFinished || scanErrored
      ? 'Scan incomplete'
      : noLockfile
        ? 'No lockfile'
        : activeCount === 0
          ? 'Clean'
          : `${activeCount} active ${activeCount === 1 ? 'vulnerability' : 'vulnerabilities'}`

  return (
    <div className="flex flex-col h-full overflow-hidden">
      <div className="flex items-center justify-between px-4 py-3 border-b border-border bg-card/40 shrink-0">
        <div className="flex items-center gap-2">
          <ShieldAlert className="w-4 h-4 text-orange-400" />
          <h3 className="font-semibold text-sm text-foreground">Security Vulnerabilities</h3>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground">{corner}</span>
          {/* Without it a failed scan's error stayed on screen until the nightly scan. */}
          <Button
            size="xs"
            variant="outline"
            disabled={scanning || scanMutation.isPending}
            onClick={() =>
              scanMutation.mutate(undefined, {
                onError: (scanError) => toast.error(`Could not start a scan: ${scanError.message}`),
              })
            }
          >
            <RefreshCw
              className={scanning || scanMutation.isPending ? 'animate-spin' : undefined}
            />
            {scanning ? 'Scanning…' : 'Scan again'}
          </Button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-3">
        {sorted.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12 text-center text-muted-foreground">
            <ShieldCheck className="w-12 h-12 text-emerald-500 mb-3" />
            <h4 className="font-medium text-foreground text-sm">
              {scanning
                ? 'Scanning…'
                : scanFinished
                  ? 'No vulnerabilities stored'
                  : 'No vulnerabilities yet'}
            </h4>
            <p className="text-xs text-muted-foreground mt-1 max-w-sm">
              {scanning
                ? 'Looking through dependencies and source. This list updates when the scan finishes.'
                : noLockfile
                  ? 'No package-lock.json or pnpm-lock.yaml to check. Commit one, then scan again.'
                  : scanFinished
                    ? 'This repository was scanned and nothing was stored.'
                    : (report?.scan?.error ?? 'A scan has not finished for this repository.')}
            </p>
          </div>
        ) : (
          sorted.map((finding) => {
            const isFixingThis = fixMutation.isPending && fixMutation.variables === finding.id
            const isCode = Boolean(finding.cweId)
            // A dependency needs a published fix to bump to; a code finding is patched by the agent.
            const canFix =
              (isCode || Boolean(finding.fixedVersion)) &&
              (finding.status === 'open' || finding.status === 'reproduced')

            return (
              <div
                key={finding.id}
                className="p-3.5 rounded-lg border border-border bg-card/60 hover:bg-card/90 transition-colors flex flex-col gap-2.5"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-2 flex-wrap">
                    <SeverityBadge severity={finding.severity} />
                    <span className="font-semibold text-sm text-foreground">
                      {finding.packageName}
                    </span>
                    <span className="inline-flex items-center gap-1 text-xs text-muted-foreground font-mono">
                      {isCode ? (
                        <span>{finding.cweId}</span>
                      ) : (
                        <span>{finding.installedVersion}</span>
                      )}
                      {finding.fixedVersion && (
                        <>
                          <ArrowRight className="w-3 h-3 text-muted-foreground/70" />
                          <span className="text-emerald-400 font-semibold">
                            {finding.fixedVersion}
                          </span>
                        </>
                      )}
                    </span>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <StatusBadge
                      status={finding.status}
                      runId={finding.runId}
                      onOpenHeal={handleOpenHeal}
                    />

                    {canFix && (
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={fixMutation.isPending}
                        onClick={() => handleFix(finding)}
                        className="h-7 text-xs px-2.5 gap-1.5"
                      >
                        {isFixingThis ? (
                          <>
                            <Loader2 className="w-3 h-3 animate-spin" />
                            Starting...
                          </>
                        ) : (
                          <>
                            <Wrench className="w-3 h-3" />
                            Fix
                          </>
                        )}
                      </Button>
                    )}
                  </div>
                </div>

                {finding.summary && (
                  <p className="text-xs text-foreground/80 line-clamp-2 leading-relaxed">
                    {finding.summary}
                  </p>
                )}

                <div className="flex items-center gap-2 text-xs text-muted-foreground pt-1 border-t border-border/40">
                  {isCode ? (
                    <span className="font-mono">{finding.advisoryId}</span>
                  ) : (
                    <a
                      href={`https://osv.dev/vulnerability/${finding.advisoryId}`}
                      target="_blank"
                      rel="noreferrer"
                      className="hover:text-foreground inline-flex items-center gap-1 text-muted-foreground/90 transition-colors"
                    >
                      <span>{finding.advisoryId}</span>
                      <ExternalLink className="w-2.5 h-2.5" />
                    </a>
                  )}

                  {finding.cveAliases.length > 0 && (
                    <>
                      <span>·</span>
                      <div className="flex items-center gap-1.5">
                        {finding.cveAliases.map((cve) => (
                          <span
                            key={cve}
                            className="px-1.5 py-0.2 rounded bg-muted/60 text-muted-foreground font-mono text-[10px]"
                          >
                            {cve}
                          </span>
                        ))}
                      </div>
                    </>
                  )}
                </div>
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}
