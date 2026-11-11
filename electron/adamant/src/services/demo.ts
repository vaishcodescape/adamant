import {
  type LatestPatch,
  type PrPublication,
  type SandboxResult,
  type SandboxVerdict,
} from '@adamant/shared'
import { parseUnifiedDiff } from '../lib/diff/parse-unified-diff'
import {
  type AuditEvent,
  type RepositoryItem,
  type RunDetail,
  type RunEvidence,
  type RunStatus,
  type RunSummary,
} from '../types/workbench'

/**
 * Sample data for demo mode. Shaped exactly like the API's responses so every
 * screen exercises the same code path it uses with live data.
 */

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()

export const DEMO_REPOSITORIES: RepositoryItem[] = [
  { id: 'repo-001', owner: 'vaishcodescape', name: 'adamant', defaultBranch: 'main' },
  { id: 'repo-002', owner: 'course-team', name: 'pytest-fixture-suite', defaultBranch: 'main' },
]

function run(
  id: string,
  repositoryId: string,
  sourceSha: string,
  status: RunStatus,
  startedMinutesAgo: number,
  durationMinutes: number,
): RunSummary {
  return {
    id,
    repositoryId,
    sourceSha,
    targetBranch: `adamant/${id}`,
    status,
    version: 1,
    createdAt: minutesAgo(startedMinutesAgo),
    updatedAt: minutesAgo(startedMinutesAgo - durationMinutes),
  }
}

// Mutable so a run started in the demo shows up in the lists.
export const demoRuns: RunSummary[] = [
  run('run-882ab1c9', 'repo-001', 'ef0a50e82c1bf439a012de94821a001122334455', 'running', 3, 3),
  run(
    'run-5d07e2f1',
    'repo-001',
    '07c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6a7b8c9',
    'awaiting_hitl',
    18,
    12,
  ),
  run('run-3c12d45e', 'repo-002', 'a12bc90fe312da54911ba847c012aa33bb44cc55', 'publishing', 25, 23),
  run('run-bb44391a', 'repo-001', '448fd10c345a9901bc334da8912e00aa11bb22cc', 'succeeded', 85, 5),
  run('run-189ad922', 'repo-002', '9921bcdef33109a888c32bc4501a99887766aa55', 'failed', 140, 5),
]

const TOKEN_PATCH = `--- a/server/auth/token.py
+++ b/server/auth/token.py
@@ -34,7 +34,11 @@ def verify_jwt_token(token: str) -> dict:
     try:
         return decode(token, key=SECRET, algorithms=["HS256"])
     except ExpiredSignatureError:
-        return None
+        # Allow bounded clock drift tolerance of 30 seconds for validation
+        payload = decode_unverified(token)
+        if abs(time.time() - payload.get("exp", 0)) <= 30:
+            return payload
+        raise AuthenticationError("Token expired")


 def refresh_token(token: str) -> str:
`

const SESSION_PATCH = `${TOKEN_PATCH}--- a/server/auth/session.py
+++ b/server/auth/session.py
@@ -12,7 +12,8 @@ from .token import verify_jwt_token

 def current_user(request) -> User | None:
     token = request.headers.get("Authorization", "").removeprefix("Bearer ")
-    claims = verify_jwt_token(token)
-    if claims is None:
-        return None
+    try:
+        claims = verify_jwt_token(token)
+    except AuthenticationError:
+        return None
     return User.get(claims["sub"])
`

const BASELINE_FAILURE = `$ pytest -x tests/test_auth.py
============================= test session starts ==============================
platform linux -- Python 3.12.4, pytest-8.3.2
collected 19 items

tests/test_auth.py ..F

=================================== FAILURES ===================================
____________________________ test_auth_token_expiry ____________________________

    def test_auth_token_expiry(client, expired_token):
        response = client.get("/me", headers=auth(expired_token))
>       assert response.status_code == 200
E       assert 401 == 200
E        +  where 401 = <Response [401]>.status_code

tests/test_auth.py:48: AssertionError
=========================== short test summary info ============================
FAILED tests/test_auth.py::test_auth_token_expiry - assert 401 == 200
========================= 1 failed, 2 passed in 2.14s ==========================`

const SESSION_RUN_ID = 'run-5d07e2f1'

function patchFor(summary: RunSummary): string {
  return summary.id === SESSION_RUN_ID ? SESSION_PATCH : TOKEN_PATCH
}

/** The pull request a run has opened: only a run that reached review or merged has one. */
function pullRequestFor(summary: RunSummary): Omit<PrPublication, 'body'> | null {
  if (summary.status !== 'awaiting_hitl' && summary.status !== 'succeeded') return null
  const repo = DEMO_REPOSITORIES.find((r) => r.id === summary.repositoryId)
  if (!repo) return null
  const number = summary.status === 'succeeded' ? 97 : 98
  return {
    number,
    url: `https://github.com/${repo.owner}/${repo.name}/pull/${number}`,
    headSha:
      summary.status === 'succeeded'
        ? '5e1f0c7a9b3d2e4f6a8c0b1d3e5f7a9c1b2d4e6f'
        : 'b7a94c1e03d25f68a9c0e1d2f3a4b5c6d7e8f901',
  }
}

/** Written the way the agent writes a PR description: what failed, the fix, the proof. */
function prBodyFor(summary: RunSummary): string {
  const sessionChange =
    summary.id === SESSION_RUN_ID
      ? ' `current_user` catches that error and still returns `None`, so its callers are unchanged.'
      : ''
  return `## What failed

\`tests/test_auth.py::test_auth_token_expiry\` asserted 200 and got 401: a token that had expired a moment earlier was rejected outright.

## The fix

\`verify_jwt_token\` now accepts a token that expired within the last 30 seconds, which allows for clock drift between services, and raises \`AuthenticationError\` past that instead of returning \`None\`.${sessionChange}

## Proof

The sandbox reran \`pytest -x tests/test_auth.py\` with this patch applied and the failing test passed.

Opened by Adamant for ${summary.id} at ${summary.sourceSha.slice(0, 7)}.
`
}

/** Evidence by status: a run only has what it could have produced so far. */
function evidenceFor(summary: RunSummary): RunEvidence | undefined {
  const patch = patchFor(summary)
  switch (summary.status) {
    case 'queued':
      return undefined
    case 'running':
      return { baselineFailure: BASELINE_FAILURE, candidatePatch: patch }
    case 'failed':
      return { baselineFailure: BASELINE_FAILURE }
    case 'awaiting_hitl':
    case 'publishing':
      return {
        baselineFailure: BASELINE_FAILURE,
        candidatePatch: patch,
        dockerValidationPassed: true,
      }
    case 'succeeded': {
      const pr = pullRequestFor(summary)
      return {
        baselineFailure: BASELINE_FAILURE,
        candidatePatch: patch,
        dockerValidationPassed: true,
        ...(pr ? { prUrl: pr.url } : {}),
      }
    }
    default:
      return { baselineFailure: BASELINE_FAILURE }
  }
}

interface DemoHistory {
  events: AuditEvent[]
  /** One row per `run.sandboxed` event, so the two never disagree. */
  sandboxResults: SandboxResult[]
}

function historyFor(summary: RunSummary): DemoHistory {
  const at = (offsetSeconds: number) =>
    new Date(Date.parse(summary.createdAt) + offsetSeconds * 1000).toISOString()
  const events: AuditEvent[] = []
  const sandboxResults: SandboxResult[] = []
  const event = (eventType: string, payload: Record<string, unknown>, offset: number): void => {
    events.push({
      id: `${summary.id}-ev-${events.length + 1}`,
      runId: summary.id,
      eventType,
      payload,
      actorUserId: null,
      createdAt: at(offset),
    })
  }
  const sandboxed = (
    attempt: number,
    verdict: SandboxVerdict,
    durationMs: number,
    offset: number,
  ): void => {
    event('run.sandboxed', { stage: 'sandbox', attempt, verdict, durationMs }, offset)
    sandboxResults.push({ attempt, verdict, durationMs, createdAt: at(offset) })
  }
  const history = { events, sandboxResults }

  event('run.queued', { sourceSha: summary.sourceSha }, 0)
  if (summary.status === 'queued') return history
  event('run.started', { retry: false }, 4)
  event(
    'run.retrieved',
    {
      stage: 'retrieve',
      location: 'tests/test_auth.py:48',
      failingTests: ['tests/test_auth.py::test_auth_token_expiry'],
      sources: ['server/auth/token.py', 'server/auth/session.py', 'tests/test_auth.py'],
      durationMs: 1_300,
    },
    5,
  )

  event('run.diagnosing', { stage: 'diagnose', attempt: 1 }, 6)
  event('run.diagnosed', { stage: 'diagnose', attempt: 1, durationMs: 38_400 }, 45)
  event('run.planning', { stage: 'plan', attempt: 1 }, 46)
  event('run.planned', { stage: 'plan', attempt: 1, durationMs: 21_900 }, 68)
  event('run.patching', { stage: 'patch', attempt: 1 }, 69)

  if (summary.status === 'failed') {
    // Two attempts: the first patch is refused before the sandbox, the second fails in it.
    event('run.attempt_failed', { attempt: 1, reason: 'patch deletes the failing assertion' }, 118)
    event('run.diagnosing', { stage: 'diagnose', attempt: 2 }, 120)
    event('run.diagnosed', { stage: 'diagnose', attempt: 2, durationMs: 27_800 }, 149)
    event('run.planning', { stage: 'plan', attempt: 2 }, 150)
    event('run.planned', { stage: 'plan', attempt: 2, durationMs: 19_600 }, 171)
    event('run.patching', { stage: 'patch', attempt: 2 }, 172)
    event(
      'run.patched',
      { stage: 'patch', attempt: 2, candidateHash: '7be41d02', durationMs: 40_700 },
      214,
    )
    event('run.sandboxing', { stage: 'sandbox', attempt: 2 }, 215)
    sandboxed(2, 'fail', 60_300, 277)
    event('run.gave_up', { attempts: 2, lastFailure: 'tests still fail' }, 280)
    return history
  }

  event(
    'run.patched',
    { stage: 'patch', attempt: 1, candidateHash: 'c9f3e1a0', durationMs: 35_200 },
    105,
  )
  event('run.sandboxing', { stage: 'sandbox', attempt: 1 }, 106)
  if (summary.status === 'running') return history

  sandboxed(1, 'pass', 41_200, 148)
  event('run.publishing', { stage: 'publish', attempt: 1 }, 150)
  const pr = pullRequestFor(summary)
  if (!pr) return history

  const opened = { prNumber: pr.number, prUrl: pr.url }
  event(
    'run.pr_opened',
    { stage: 'publish', attempt: 1, ...opened, headSha: pr.headSha, durationMs: 24_600 },
    175,
  )
  if (summary.status === 'awaiting_hitl') {
    event('run.awaiting_review', opened, 176)
    return history
  }
  event('run.merged', opened, 300)
  return history
}

/** What GET /runs/:id returns as `latestPatch`: the newest patch that passed the sandbox. */
function latestPatchFor(summary: RunSummary, sandboxResults: SandboxResult[]): LatestPatch | null {
  if (!sandboxResults.some((result) => result.verdict === 'pass')) return null
  const diff = patchFor(summary)
  return {
    diff,
    truncated: false,
    files: parseUnifiedDiff(diff).map((file) => ({
      path: file.path,
      additions: file.additions,
      deletions: file.deletions,
    })),
  }
}

export function demoDetail(id: string): RunDetail {
  const summary = demoRuns.find((r) => r.id === id)
  if (!summary) throw new Error(`Run ${id} was not found`)
  const evidence = evidenceFor(summary)
  const { events, sandboxResults } = historyFor(summary)
  const pr = pullRequestFor(summary)
  return {
    run: summary,
    auditEvents: events,
    sandboxResults,
    prPublication: pr ? { ...pr, body: prBodyFor(summary) } : null,
    latestPatch: latestPatchFor(summary, sandboxResults),
    ...(evidence ? { evidence } : {}),
  }
}

export interface DemoActivity {
  id: string
  minutesAgo: number
  type: string
  data: Record<string, unknown>
}

// Shaped after what GET /activity streams: `webhook:<event>` and `audit:<event_type>`.
export const DEMO_ACTIVITY: DemoActivity[] = [
  {
    id: 'audit_6',
    minutesAgo: 1,
    type: 'audit:run.sandboxed',
    data: { run_id: 'run-5d07e2f1', verdict: 'pass' },
  },
  {
    id: 'audit_5',
    minutesAgo: 2,
    type: 'audit:run.patched',
    data: { run_id: 'run-882ab1c9', attempt: 1 },
  },
  {
    id: 'audit_4',
    minutesAgo: 3,
    type: 'audit:run.diagnosed',
    data: { run_id: 'run-882ab1c9', failing_tests: ['test_auth_token_expiry'] },
  },
  {
    id: 'wh_3',
    minutesAgo: 3,
    type: 'webhook:workflow_run',
    data: { action: 'completed', conclusion: 'failure', repository: 'vaishcodescape/adamant' },
  },
  {
    id: 'audit_2',
    minutesAgo: 80,
    type: 'audit:run.merged',
    data: { run_id: 'run-bb44391a', number: 97 },
  },
]
