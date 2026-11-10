// Ported from traycer clients/gui-app/src/components/settings/panels/app-diagnostics-settings-panel.tsx
// (MIT). Hosts, replica memory and the runner log bridge are dropped. This page is the desktop
// app's own log and its own CPU, memory and process count.
import { type ReactNode } from 'react'
import { SettingsPanelShell } from '@/components/settings/settings-panel-shell'
import { SettingsGroup } from '@/components/settings/settings-group'
import { APP_DIAGNOSTICS } from '@/components/settings/panels/app-diagnostics-settings.definitions'
import { Button } from '@/components/ui/button'
import { useLogTailQuery, useResourceUsageQuery } from '@/hooks/api/use-app'
import { desktopBridge } from '@/lib/api/data-client'
import { formatMemoryBytes } from '@/lib/resources/format-resource-usage'

export function AppDiagnosticsSettingsPanel(): ReactNode {
  const usage = useResourceUsageQuery()
  const log = useLogTailQuery()
  const reading = usage.data
  return (
    <SettingsPanelShell
      title={APP_DIAGNOSTICS.page.label}
      description="The desktop app's own log, and the CPU, memory and processes it is using."
    >
      <SettingsGroup
        group={APP_DIAGNOSTICS.definitions.memory}
        showTitle
        tone="default"
        dataTestId="app-diagnostics-memory"
        fill={false}
      >
        <p className="px-4 py-3 text-ui-sm text-muted-foreground">
          {reading === undefined
            ? 'No reading yet.'
            : `${reading.cpuPercent.toFixed(0)}% CPU · ${formatMemoryBytes(reading.memoryBytes)} · ${reading.processCount} processes`}
        </p>
      </SettingsGroup>
      <SettingsGroup
        group={APP_DIAGNOSTICS.definitions.logDetail}
        showTitle
        tone="default"
        dataTestId="app-diagnostics-log"
        fill={false}
      >
        <div className="flex items-center justify-between gap-3 px-4 py-3">
          <p className="min-w-0 truncate text-ui-xs text-muted-foreground">
            {log.data?.path ?? 'The log file is not available in this window.'}
          </p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              void desktopBridge()?.revealLogFile()
            }}
          >
            Show log file
          </Button>
        </div>
        <pre className="max-h-80 overflow-auto px-4 pb-4 font-mono text-ui-xs whitespace-pre-wrap text-foreground">
          {log.data === undefined ? 'No log yet.' : log.data.lines.join('\n')}
        </pre>
      </SettingsGroup>
    </SettingsPanelShell>
  )
}
