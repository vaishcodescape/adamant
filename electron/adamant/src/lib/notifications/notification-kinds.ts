// The two vocabularies Traycer's indicator registry keys on, from traycer
// protocol/src/host/notifications/host-notifications.ts (MIT). Adamant raises a subset of them
// for heals (approval for a PR waiting on review, failure, done); the rest stay in the union so
// the ported registry is unchanged.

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
