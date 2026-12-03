import { useEffect, useState, type ReactNode } from 'react'
import { type AgentApprovalRequest } from '@adamant/desktop-contract'
import { Button } from '@/components/ui/button'

/** Presents the approval requests sent by the desktop host. */
export function AgentApprovalHost(): ReactNode {
  const [queue, setQueue] = useState<AgentApprovalRequest[]>([])
  useEffect(
    () =>
      window.adamant.onAgentApproval((request) => {
        setQueue((current) => [...current, request])
      }),
    [],
  )
  const current = queue[0]
  if (!current) return null
  const answer = (decision: 'allow' | 'deny') => {
    void window.adamant.respondAgentApproval({ id: current.id, decision })
    setQueue((items) => items.filter((item) => item.id !== current.id))
  }
  const title =
    current.kind === 'turn'
      ? 'Allow file changes in this folder?'
      : current.kind === 'github-write'
        ? 'Allow this change to be pushed to GitHub?'
        : current.kind === 'command'
          ? 'Allow this command?'
          : 'Allow this file change?'
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="agent-approval-title"
      className="fixed inset-x-0 bottom-4 z-50 mx-auto flex w-[min(32rem,calc(100%-2rem))] flex-col gap-3 rounded-lg border border-border bg-background p-4 shadow-lg"
    >
      <div className="flex flex-col gap-1">
        <h2 id="agent-approval-title" className="text-sm font-medium">
          {title}
        </h2>
        <p className="text-ui-xs text-muted-foreground">{current.cwd}</p>
        {current.kind !== 'turn' ? (
          <p className="max-h-24 overflow-auto whitespace-pre-wrap font-mono text-ui-xs">
            {current.description}
          </p>
        ) : null}
      </div>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={() => answer('deny')}>
          Decline
        </Button>
        <Button type="button" onClick={() => answer('allow')}>
          {current.kind === 'github-write' ? 'Allow once' : 'Allow'}
        </Button>
      </div>
    </div>
  )
}
