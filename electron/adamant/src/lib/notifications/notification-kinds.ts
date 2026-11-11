export type HostNotificationKind =
  | 'agent.stopped'
  | 'agent.stalled'
  | 'workspace.operation.failed'
  | 'approval.requested'
  | 'interview.requested'
  | 'host.operation.finished'
  | 'browser.human.needed'
  | 'secret.grant.requested'
  | 'secret.export.minted'
  | 'secret.rotated'
  | 'team.member.removed'

export type HostNotificationSeverity = 'info' | 'needs_action' | 'failure' | 'done'
