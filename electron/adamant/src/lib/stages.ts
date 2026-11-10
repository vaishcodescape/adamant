import { type AuditEvent, type RunDetail } from '../types/workbench'

export type StageState = 'done' | 'failed' | 'active' | 'waiting' | 'pending'

export interface Stage {
  key: 'diagnose' | 'patch' | 'sandbox' | 'publish' | 'merge'
  title: string
  state: StageState
  /** One short line under the title. */
  detail: string
  /** When the stage finished (or failed), from the audit trail. */
  at: string | null
}

/**
 * The audit events the worker writes for each stage (server/agent/nodes.ts).
 * `start` means in progress, `done` finished, `fail` stopped the run.
 */
const STAGE_EVENTS: Record<Stage['key'], { start: string[]; done: string[]; fail: string[] }> = {
  diagnose: { start: ['run.started', 'run.diagnosing'], done: ['run.diagnosed'], fail: [] },
  patch: {
    start: ['run.planning', 'run.planned', 'run.patching', 'run.investigated'],
    done: ['run.patched'],
    fail: [],
  },
  sandbox: { start: ['run.sandboxing'], done: [], fail: [] },
  publish: { start: ['run.publishing'], done: ['run.pr_opened'], fail: ['run.publish_failed'] },
  merge: { start: ['run.awaiting_review'], done: ['run.merged'], fail: ['run.merge_failed'] },
}

const TITLES: Record<Stage['key'], string> = {
  diagnose: 'Reproduce',
  patch: 'Patch',
  sandbox: 'Sandbox',
  publish: 'Pull request',
  merge: 'Merge',
}

function last(events: AuditEvent[], types: string[]): AuditEvent | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    const ev = events[i]
    if (ev && types.includes(ev.eventType)) return ev
  }
  return undefined
}

/** The PR the run opened, from `run.pr_opened` (live) or the demo evidence. */
export function pullRequestOf(detail: RunDetail): { url: string; number: number | null } | null {
  const opened = last(detail.auditEvents, ['run.pr_opened', 'run.awaiting_review', 'run.merged'])
  const url = opened?.payload.prUrl
  if (typeof url === 'string' && url.startsWith('https://')) {
    const n = opened?.payload.prNumber
    return { url, number: typeof n === 'number' ? n : null }
  }
  return detail.evidence?.prUrl ? { url: detail.evidence.prUrl, number: null } : null
}

/**
 * The run's progress as far as its status, audit trail and evidence show it.
 * Nothing is assumed to have passed: a stage with no event is pending, not green.
 */
export function deriveStages(detail: RunDetail): Stage[] {
  const { run, auditEvents: events, evidence } = detail
  const finished = ['succeeded', 'failed', 'aborted', 'report_only'].includes(run.status)
  const failedRun = run.status === 'failed' || run.status === 'aborted'

  const sandboxed = last(events, ['run.sandboxed'])
  const verdict =
    typeof sandboxed?.payload.verdict === 'string'
      ? sandboxed.payload.verdict
      : evidence?.dockerValidationPassed === true
        ? 'pass'
        : evidence?.dockerValidationPassed === false
          ? 'fail'
          : null
  const attempts = events.filter((e) => e.eventType === 'run.attempt_failed').length

  const stages: Stage[] = (Object.keys(STAGE_EVENTS) as Stage['key'][]).map((key) => {
    const spec = STAGE_EVENTS[key]
    const doneEvent = last(events, spec.done)
    const failEvent = last(events, spec.fail)
    const started = last(events, spec.start)
    let state: StageState = 'pending'
    let at: string | null = null

    if (key === 'sandbox') {
      if (verdict === 'pass') state = 'done'
      else if (verdict) state = 'failed'
      else if (started) state = 'active'
      at = sandboxed?.createdAt ?? null
    } else if (failEvent) {
      state = 'failed'
      at = failEvent.createdAt
    } else if (doneEvent) {
      state = 'done'
      at = doneEvent.createdAt
    } else if (key === 'merge' && run.status === 'awaiting_hitl') {
      state = 'waiting'
      at = started?.createdAt ?? null
    } else if (started) {
      state = 'active'
    }

    // Demo runs carry evidence instead of the worker's events.
    if (state === 'pending' && key === 'diagnose' && evidence?.baselineFailure) state = 'done'
    if (state === 'pending' && key === 'patch' && evidence?.candidatePatch) state = 'done'
    if (state === 'pending' && key === 'publish' && evidence?.prUrl) state = 'done'
    if (state === 'pending' && key === 'merge' && run.status === 'succeeded') state = 'done'
    if (state === 'pending' && key === 'merge' && run.status === 'awaiting_hitl') state = 'waiting'

    const detailText: Record<StageState, string> = {
      done: {
        diagnose: 'Failure reproduced',
        patch: 'Candidate ready',
        sandbox: 'Tests pass',
        publish: 'PR opened',
        merge: 'Merged',
      }[key],
      failed: {
        diagnose: 'Could not reproduce',
        patch: 'No usable patch',
        sandbox: verdict === 'timeout' ? 'Timed out' : 'Tests still fail',
        publish: 'Could not open PR',
        merge: 'Merge refused',
      }[key],
      active: 'In progress',
      waiting: 'Waiting for your review',
      pending: '',
    }

    return { key, title: TITLES[key], state, at, detail: detailText[state] }
  })

  // A run that ended without finishing a stage failed there.
  const firstOpen = stages.findIndex((s) => s.state === 'active' || s.state === 'pending')
  if (failedRun && firstOpen !== -1) {
    const s = stages[firstOpen]
    const gaveUp = last(events, ['run.gave_up'])
    if (s && !stages.some((x) => x.state === 'failed')) {
      stages[firstOpen] = {
        ...s,
        state: 'failed',
        detail: run.status === 'aborted' ? 'Aborted' : 'Run stopped here',
        at: gaveUp?.createdAt ?? null,
      }
    }
  }

  // Only the first unfinished stage is in progress; finished runs have none.
  let seenActive = false
  const settled = stages.map((s) => {
    if (s.state !== 'active') return s
    if (finished || seenActive) return { ...s, state: 'pending' as const, detail: '' }
    seenActive = true
    return s
  })

  if (attempts > 0) {
    const i = settled.findIndex((s) => s.key === 'patch')
    const s = settled[i]
    if (s) {
      settled[i] = {
        ...s,
        detail: [s.detail, `${attempts} failed attempt${attempts === 1 ? '' : 's'}`]
          .filter(Boolean)
          .join(' · '),
      }
    }
  }

  return settled
}

/** Readable words for the worker's dotted event names. */
export function eventLabel(type: string): string {
  const known: Record<string, string> = {
    'run.queued': 'Run queued',
    'run.started': 'Worker picked up the run',
    'run.diagnosing': 'Reproducing the failure',
    'run.diagnosed': 'Failure reproduced',
    'run.retrieved': 'Relevant code gathered',
    'run.investigated': 'Investigation finished',
    'run.planning': 'Planning a fix',
    'run.planned': 'Fix planned',
    'run.plan_updated': 'Plan updated',
    'run.patching': 'Writing the patch',
    'run.patched': 'Patch written',
    'run.sandboxing': 'Testing in sandbox',
    'run.sandboxed': 'Sandbox finished',
    'run.attempt_failed': 'Attempt failed',
    'run.agent_tried': 'Agent attempt',
    'run.publishing': 'Opening pull request',
    'run.pr_opened': 'Pull request opened',
    'run.publish_failed': 'Pull request failed',
    'run.awaiting_review': 'Waiting for review',
    'run.merged': 'Pull request merged',
    'run.merge_failed': 'Merge failed',
    'run.gave_up': 'Gave up',
    'model.call': 'Model call',
    'agent.tool': 'Agent tool call',
    'agent.run': 'Agent run',
  }
  if (known[type]) return known[type]
  const bare = type.replace(/^(run|audit|webhook)[.:]/, '').replace(/[._:]/g, ' ')
  return bare.charAt(0).toUpperCase() + bare.slice(1)
}
