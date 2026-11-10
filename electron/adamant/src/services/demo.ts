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
@@ -12,9 +12,9 @@ from .token import verify_jwt_token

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

/** Evidence by status: a run only has what it could have produced so far. */
function evidenceFor(summary: RunSummary): RunEvidence | undefined {
  const patch = summary.id === 'run-5d07e2f1' ? SESSION_PATCH : TOKEN_PATCH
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
    case 'succeeded':
      return {
        baselineFailure: BASELINE_FAILURE,
        candidatePatch: patch,
        dockerValidationPassed: true,
        prUrl: 'https://github.com/vaishcodescape/adamant/pull/97',
      }
    default:
      return { baselineFailure: BASELINE_FAILURE }
  }
}

function auditEventsFor(summary: RunSummary): AuditEvent[] {
  const at = (offsetSeconds: number) =>
    new Date(Date.parse(summary.createdAt) + offsetSeconds * 1000).toISOString()
  const event = (
    n: number,
    eventType: string,
    payload: Record<string, unknown>,
    offset: number,
  ): AuditEvent => ({
    id: `${summary.id}-ev-${n}`,
    runId: summary.id,
    eventType,
    payload,
    actorUserId: null,
    createdAt: at(offset),
  })

  const events = [
    event(1, 'run.queued', { sourceSha: summary.sourceSha }, 0),
    event(2, 'run.started', { retry: false }, 4),
  ]
  if (summary.status === 'queued') return events.slice(0, 1)

  events.push(event(3, 'run.diagnosing', { stage: 'diagnose', attempt: 1 }, 6))
  events.push(event(4, 'run.diagnosed', { stage: 'diagnose', attempt: 1, durationMs: 38_400 }, 45))
  events.push(event(5, 'run.planning', { stage: 'plan', attempt: 1 }, 46))
  events.push(event(6, 'run.planned', { stage: 'plan', attempt: 1, durationMs: 21_900 }, 68))
  events.push(event(7, 'run.patching', { stage: 'patch', attempt: 1 }, 69))

  if (summary.status === 'failed') {
    events.push(
      event(
        8,
        'run.attempt_failed',
        { attempt: 1, reason: 'patch deletes the failing assertion' },
        160,
      ),
    )
    events.push(event(9, 'run.gave_up', { attempts: 2, lastFailure: 'tests still fail' }, 280))
    return events
  }

  events.push(
    event(
      8,
      'run.patched',
      { stage: 'patch', attempt: 1, candidateHash: 'c9f3e1a0', durationMs: 35_200 },
      105,
    ),
  )
  if (summary.status === 'running') {
    events.push(event(9, 'run.sandboxing', { stage: 'sandbox', attempt: 1 }, 106))
    return events
  }

  events.push(event(9, 'run.sandboxing', { stage: 'sandbox', attempt: 1 }, 106))
  events.push(
    event(
      10,
      'run.sandboxed',
      { stage: 'sandbox', attempt: 1, verdict: 'pass', durationMs: 41_200 },
      148,
    ),
  )
  events.push(event(11, 'run.publishing', { stage: 'publish', attempt: 1 }, 150))
  if (summary.status === 'publishing') return events

  const pr = { prNumber: 97, prUrl: 'https://github.com/vaishcodescape/adamant/pull/97' }
  events.push(event(12, 'run.pr_opened', { stage: 'publish', attempt: 1, ...pr }, 175))
  if (summary.status === 'awaiting_hitl') {
    events.push(event(13, 'run.awaiting_review', pr, 176))
    return events
  }
  events.push(event(13, 'run.merged', pr, 300))
  return events
}

export function demoDetail(id: string): RunDetail {
  const summary = demoRuns.find((r) => r.id === id)
  if (!summary) throw new Error(`Run ${id} was not found`)
  const evidence = evidenceFor(summary)
  return {
    run: summary,
    auditEvents: auditEventsFor(summary),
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
