# M3-3: End-to-End Security Vulnerability Healing Integration Plan

**Branch:** `feat/security-healing-integration`  
**Parent PRs merged:** #158 (M3-1 scanner), #159 (M3-2 oracle)  
**Main HEAD:** `d91d0ae`  
**Audit date:** 2026-11-19  
**Status:** Architecture approved — awaiting implementation.

> [!IMPORTANT]
> All five open questions (Q1–Q5) have been reviewed and resolved by the project owner.
> This document reflects the **approved architecture**. No open questions remain.
> Do not begin implementation without reading this document in full.

---

## 1. Architecture Overview

### 1.1 Current Execution Flow (as-built)

```mermaid
flowchart TD
    A["GitHub webhook\n(push / PR)"] --> B["webhookStore.createQueuedRun\n(security: idempotency key prefix)"]
    B --> C["enqueueGraphStep\n(jobs.ts — vulnerabilityRepair payload only)"]
    C --> D["graphile_worker: graph_step job"]
    D --> E["worker/index.ts: graphStep()"]
    E --> F["loadRun → HealRun\n(codeVulnerabilityRepair field DEFINED but NOT LOADED)"]
    F --> G["createRunProviders\n(providers.ts)"]
    G -->|"run.vulnerabilityRepair"| H["OSV sandbox: lockfile check + CI"]
    G -->|"run.codeVulnerabilityRepair"| I["Oracle sandbox: CI + runTraversalOracle\n(HELD_OUT_INPUTS)"]
    I --> J["deep heal graph\n(deep.ts → repair agent)"]
    J --> K["HITL gate: awaiting_hitl status\n(claimForMerge in runs.ts)"]
    K --> L["hitl_merge worker → GitHub PR merge"]

    M["Scheduled security_scan job"] --> N["scan.ts: securityScanStep\n(OSV only — lockfile scan)"]
    N --> O["securityFindings DB upsert\n(OSV findings only)"]

    P["code-scan.ts: scanSourceCode()"] -.->|"NEVER CALLED\nfrom any worker or API"| Q["Dead library — test only"]
    R["oracle.ts: runReproductionCheck()"] -.->|"NEVER CALLED\nfrom API or healing trigger"| S["Dead function — test only"]
    T["scan.ts: upsertCodeFinding()\nmarkFindingReproduced()"] -.->|"NEVER CALLED\nfrom any non-test code"| U["Dead store methods — test only"]
```

### 1.2 Approved M3-3 Execution Flow

> [!NOTE]
> Key architectural decisions approved by the project owner (Q1–Q5):
>
> - **Q1 (Repository-aware reproduction):** Reproduction tests the actual repository at the exact scanned commit SHA, not the static localhost fixture.
> - **Q2 (Confidence threshold):** Only `high`-confidence CWE-22 findings are persisted. `medium` findings are logged for diagnostics only.
> - **Q3 (Scan trigger):** CWE-22 scanning integrates into the existing `security_scan` worker job alongside OSV scanning.
> - **Q4 (OSV lifecycle fix):** Both OSV and CWE-22 findings follow the same consistent `open → reproduced → fixing → fixed` lifecycle. The existing OSV gap is fixed in M3-3.
> - **Q5 (Option A — Worker-side reproduction):** Reproduction runs entirely inside the worker's Docker sandbox. The API server never calls `runReproductionCheck()` or depends on `ORACLE_FIXTURE_URL`. The API authenticates the request, validates the finding, and queues the run. The worker performs repository-aware reproduction before the repair graph begins.

```mermaid
flowchart TD
    A["security_scan job\n(scheduled / on-push)"] --> B["OSV lockfile scan\n(unchanged)"]
    A --> C["NEW: scanSourceCode()\nper repo at headSha"]
    C --> D{"confidence?"}
    D -->|"high"| E["NEW: upsertCodeFinding()\nstatus=open, oracleStatus=null"]
    D -->|"medium"| F["Diagnostic log only\n(not stored)"]

    G["API: POST /repositories/:id/\ncode-vulnerabilities/:findingId/fix"] --> H["Auth + finding validation\n(cweId present, status not fixing/fixed/ignored)"]
    H --> I["Idempotency + 3-run limit"]
    I --> J["createQueuedRun\n(codeVulnerabilityRepair payload)"]
    J --> K["Mark finding status = 'fixing'"]

    J --> L["enqueueGraphStep\n(+ codeVulnerabilityRepair field)"]
    L --> M["graphStep: parse codeVulnerabilityRepair\n+ SHA validation"]
    M --> N["NEW: runWorkerReproductionCheck()\ncheckout targetSha, install, start server\nfire DEV_INPUTS inside Docker"]
    N -->|"reproduced"| O["Mark finding status = 'reproduced'\noracleStatus = 'passed'"]
    O --> P["createRunProviders: activeSandbox\n(already complete — CI + oracle)"]
    P --> Q["repair agent: getFailureLogs()\n(already complete — CWE-22 prompt)"]
    Q --> R["HITL gate\n(unchanged)"]
    R --> S["hitl_merge → PR merged\non GitHub"]
    S --> T["settleHitlMerge()\n→ markFindingFixed(findingId)\nstatus = 'fixed'"]

    N -->|"not_reproduced /\ninconclusive / error /\nunsupported"| U["Fail closed:\nmark run 'failed'\nrevert finding to 'open'\nno repair graph"]
```

---

## 2. API vs. Worker Responsibilities

### 2.1 API Layer (synchronous, no Docker)

The API server is responsible for:

| Responsibility                       | Detail                                                                                           |
| ------------------------------------ | ------------------------------------------------------------------------------------------------ |
| Authenticate user                    | Same auth pattern as OSV route                                                                   |
| Validate finding                     | `cweId` must be set (confirms code finding); `advisoryId` must be present (synthetic CWE-22 key) |
| Status guard                         | Reject `'fixing'` (return existing runId), `'fixed'`, `'ignored'`                                |
| Idempotency                          | Key: `code-security:<findingId>:<scannedSha>`; return existing run if present                    |
| 3-run open limit                     | Same cap as OSV route                                                                            |
| Queue the run                        | `createQueuedRun({ ..., codeVulnerabilityRepair })`                                              |
| Mark finding `'fixing'`              | Immediately after queuing (before worker starts)                                                 |
| Return `{ runId, status: 'queued' }` | HTTP 201                                                                                         |

The API **never** calls `runReproductionCheck()`, `runWorkerReproductionCheck()`, starts Docker containers, or depends on `ORACLE_FIXTURE_URL`.

### 2.2 Worker Layer (async, Docker sandbox)

The worker is responsible for:

| Step                               | Detail                                                                                                      |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Checkout `targetSha`               | Via `git.fetch()` + `git.checkout()` before any sandbox work                                                |
| Run `runWorkerReproductionCheck()` | New function in `server/security/worker-reproduction.ts`                                                    |
| Install dependencies               | In a network-bridged container                                                                              |
| Start the target HTTP server       | In a Docker container on a random host port                                                                 |
| Fire `DEV_INPUTS`                  | HTTP requests to the started server (not `localhost:4578`)                                                  |
| Collect evidence                   | HTTP status codes, response bodies per input                                                                |
| Shut down the server container     | Always in `finally` block                                                                                   |
| Update `oracleStatus`              | `'passed'` on reproduction; appropriate status otherwise                                                    |
| Proceed with repair graph          | Only if reproduction result is `'reproduced'`                                                               |
| Fail closed                        | On `not_reproduced`, `inconclusive`, `error`, `unsupported` → mark run `failed`, revert finding to `'open'` |
| Post-repair oracle                 | `runTraversalOracle(HELD_OUT_INPUTS)` via existing `providers.ts` sandbox                                   |
| Mark `'fixed'`                     | Only via `settleHitlMerge()` after PR is merged on GitHub                                                   |

---

## 3. Worker-Side Reproduction Design

### 3.1 New Module: `server/security/worker-reproduction.ts`

```typescript
export interface WorkerReproductionResult {
  status: 'reproduced' | 'not_reproduced' | 'inconclusive' | 'error' | 'unsupported'
  evidence: Array<{ input: string; httpStatus: number; body: string }>
  errorMessage?: string
}

export async function runWorkerReproductionCheck(
  workspacePath: string,
  finding: CodeVulnerabilityRepair,
  docker: DockerSandboxProvider,
): Promise<WorkerReproductionResult>
```

### 3.2 Reproduction Algorithm

```
1. Detect repository type (Node.js only in M3-3; others → 'unsupported')
   - Require package.json with a `start` script
   - If absent → return { status: 'unsupported' }

2. Install dependencies
   - Docker container: network='bridge', image=node:lts-alpine
   - Command: npm ci --no-audit --no-fund
   - Timeout: 120s
   - Failure → return { status: 'error', errorMessage: '...' }

3. Allocate a random host port P (avoid 4578 to prevent fixture collisions)

4. Start the HTTP server in a Docker container
   - Bind mount: workspacePath → /app (read-only during reproduction)
   - Port binding: P → 3000 (or detected port)
   - Network: 'bridge' (server needs localhost-only, no external)
   - Command: node <entryPoint> or npm start
   - Timeout: start-up poll 10s via GET /health or GET /

5. Fire each DEV_INPUT as an HTTP request to http://localhost:P/<path>?file=<payload>
   - Collect { httpStatus, body } per input
   - Never log raw payloads to agent-visible channels

6. Kill the server container (always in finally)

7. Classify result:
   - If any input produces a traversal violation (HTTP 200 with file contents outside root,
     or HTTP 500 with file-system error revealing traversal):
     → { status: 'reproduced', evidence }
   - If all inputs returned safe responses (403, 404, or empty body):
     → { status: 'not_reproduced', evidence }
   - If server did not start in 10s:
     → { status: 'inconclusive', errorMessage: 'Server did not start within timeout' }
   - If Docker unavailable:
     → { status: 'error', errorMessage: docker.unavailable(image) }
```

### 3.3 Supported Repository Requirements

A repository is supported for worker-side reproduction if:

- Has `package.json` with a `start` script (or identifiable `server.ts`/`index.ts` entry point)
- Exposes an HTTP endpoint on a detectable port (default 3000, then `PORT` env var, then first `listen(X)` in entry point)
- Is a Node.js project (Python, Go, Rust deferred to a later milestone)

If any requirement is unmet → reproduction returns `'unsupported'` → finding stays `'open'` → heal run is not created.

### 3.4 Fail-Closed Conditions

| Condition                          | Result           | Finding status                       |
| ---------------------------------- | ---------------- | ------------------------------------ |
| Docker unavailable                 | `error`          | Reverts to `'open'`                  |
| No `package.json` / `start` script | `unsupported`    | Stays `'open'`                       |
| Install fails (npm ci)             | `error`          | Reverts to `'open'`                  |
| Server won't start in 10s          | `inconclusive`   | Reverts to `'open'`                  |
| Traversal not demonstrated         | `not_reproduced` | Reverts to `'open'`                  |
| Traversal demonstrated             | `reproduced`     | Stays `'reproduced'` → repair begins |

> [!CAUTION]
> None of the fail-closed outcomes (`error`, `unsupported`, `inconclusive`, `not_reproduced`) may transition a finding to `'fixing'` or `'fixed'`. The repair graph must not start. This is enforced at the worker level, before `createRunProviders()` is called.

### 3.5 Filesystem Race and Symlink Limitations

- Symlink escape testing: classified `inconclusive` when the Docker filesystem does not support `readlink` resolution across bind-mount boundaries. Never count an unexecuted symlink test as a pass.
- SHA preservation: `targetSha` is validated against the queued run's `baseSha` in `graphStep` before reproduction starts. A mismatch throws immediately.
- Race condition: a small window exists between `git.checkout(targetSha)` and container start. This is inherent to the design; it cannot be fully eliminated. Document as known limitation.

---

## 4. Correct Finding Lifecycle

```
open
  │
  │   [worker: checkout targetSha, install, start server, fire DEV_INPUTS]
  │
  ├── not_reproduced / inconclusive / error / unsupported
  │       └── stays open (no heal run created, run marked 'failed')
  │
  └── reproduced
        │   finding.status = 'reproduced'
        │   finding.oracleStatus = 'passed'
        │
        │   [repair graph: agent edits code, runs CI + HELD_OUT oracle]
        │
        ├── run failed (CI or oracle inconclusive/error/not_reproduced)
        │       └── reverts to 'reproduced' (retry allowed)
        │
        └── awaiting_hitl
              │   finding.status = 'fixing' (stays here until PR merged)
              │
              └── PR merged on GitHub
                    │   settleHitlMerge() → markFindingFixed(findingId)
                    └── fixed  ✅
```

### 4.1 Lifecycle Rules (non-negotiable)

| Rule                                                               | Enforcement                                                                    |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------ |
| `'fixed'` only after PR merged                                     | `markFindingFixed()` called exclusively from `settleHitlMerge()`               |
| `inconclusive`/`error` during post-repair oracle → never `'fixed'` | `'error'` sandbox verdict → run `'failed'` → finding reverts to `'reproduced'` |
| `not_reproduced` during pre-repair check → heal run never created  | Worker fail-closed path; run marked `'failed'` before repair graph starts      |
| `awaiting_hitl` → finding stays `'fixing'`                         | No status change in `markFinished('awaiting_hitl')`                            |
| Run `'failed'` → `'reproduced'` (not `'open'`)                     | Retry the heal, not the reproduction                                           |

### 4.2 `settleHitlMerge()` — Required Hook

`markFindingFixed(findingId)` must be called from `settleHitlMerge()` after a successful PR merge.

**Implementation path:**

- Store `findingId` in the `runs` table (or `pr_publications`) when the run is created with `codeVulnerabilityRepair`
- In `settleHitlMerge()`, retrieve `findingId` from the settled run and call `securityStore.markFindingFixed(findingId)`

This hook also applies to **OSV findings** (Q4 fix):

- When an OSV vulnerability repair run is settled via `settleHitlMerge()`, call `markFindingFixed(finding.id)` for the associated OSV finding
- Both finding types use the same `markFindingFixed()` store method

---

## 5. OSV Lifecycle Gap Fix (Q4)

The existing OSV `POST /vulnerabilities/:id/fix` route never calls `markFindingFixed()` after a run succeeds. This is a pre-existing gap that M3-3 must fix.

### 5.1 Required Changes for OSV Parity

| Change                          | File                                       | Description                                                             |
| ------------------------------- | ------------------------------------------ | ----------------------------------------------------------------------- |
| Store `findingId` in queued run | `webhookStore.ts` / `runs` table           | Add `vulnerabilityFindingId?: string` to run metadata                   |
| Retrieve `findingId` in settle  | `hitl_merge` worker or `settleHitlMerge()` | Look up `findingId` from the settled run                                |
| Call `markFindingFixed()`       | `scan.ts` SecurityStore                    | Reuse existing method                                                   |
| OSV `run failed` → revert       | `worker/index.ts`                          | On `'failed'`, call `markFindingStatus(findingId, 'open')` for OSV runs |

### 5.2 OSV Lifecycle (corrected)

```
open → [user triggers /fix] → fixing → [settleHitlMerge] → fixed
                                     ↑
                        (run failed: reverts to 'open' — unlike code findings
                         which revert to 'reproduced')
```

> [!NOTE]
> OSV findings revert to `'open'` on run failure (not `'reproduced'`), because OSV findings do not have a repository-aware reproduction step. Code findings revert to `'reproduced'` because they have already been confirmed exploitable.

---

## 6. Architecture Audit Findings

### 6.1 Files Inspected

| File                                     | Lines | Role                                    |
| ---------------------------------------- | ----- | --------------------------------------- |
| `server/security/code-scan.ts`           | 641   | CWE-22 static scanner                   |
| `server/security/oracle.ts`              | 505   | Traversal reproduction oracle           |
| `server/security/scan.ts`                | 650   | OSV scanner + SecurityStore             |
| `server/worker/providers.ts`             | 331   | Run provider factory                    |
| `server/worker/runs.ts`                  | 592   | HealRun types + HITL logic              |
| `server/worker/git-provider.ts`          | 129   | GitProvider: CWE-22 repair prompt       |
| `server/worker/index.ts`                 | 892   | Worker task handlers                    |
| `server/worker/sandbox-provider.ts`      | 523   | DockerSandboxProvider + `reproduce()`   |
| `server/sandbox/docker-sandbox.ts`       | 572   | DockerSandbox: resource limits, cleanup |
| `server/worker/sandbox-profile.ts`       | 314   | `detectSandboxSettings()`               |
| `server/api/routes/security.ts`          | 236   | Security API routes                     |
| `server/api/services/webhookStore.ts`    | 522   | Run queuing + idempotency               |
| `server/api/services/jobs.ts`            | ~65   | `enqueueGraphStep`                      |
| `server/db/schema/security.ts`           | 69    | `security_findings` table               |
| `packages/contract/src/code-security.ts` | 92    | Shared types                            |
| `packages/contract/src/heal-settings.ts` | 316   | `VulnerabilityRepair`, heal settings    |

### 6.2 What Is Already Implemented (M3-1 + M3-2) ✅

| Component                                             | Location              | Status                                                   |
| ----------------------------------------------------- | --------------------- | -------------------------------------------------------- |
| `scanSourceCode()` — CWE-22 static analysis           | `code-scan.ts:521`    | Complete but **unconnected**                             |
| `runTraversalOracle()` — HELD_OUT_INPUTS validation   | `oracle.ts`           | Called from `providers.ts` ✅                            |
| `runReproductionCheck()` — DEV_INPUTS (fixture-based) | `oracle.ts:428`       | Complete; **not used in M3-3** (replaced by worker-side) |
| `upsertCodeFinding()` / `markFindingReproduced()`     | `scan.ts`             | Implemented but **unconnected**                          |
| Oracle sandbox in `createRunProviders`                | `providers.ts:242`    | Fully wired ✅                                           |
| CWE-22 repair prompt in `getFailureLogs()`            | `git-provider.ts:112` | Fully wired ✅                                           |
| `HealRun.codeVulnerabilityRepair` field               | `runs.ts:37`          | Type defined ✅                                          |
| `CodeVulnerabilityRepair` schema                      | `code-security.ts`    | Complete ✅                                              |
| DB schema: `cwe_id`, `reproduced`, `oracle_status`    | `schema/security.ts`  | Complete ✅                                              |
| Docker sandbox: resource limits, cleanup              | `docker-sandbox.ts`   | Complete ✅                                              |
| `DockerSandboxProvider.reproduce()`                   | `sandbox-provider.ts` | Exists; not reused (new function)                        |
| `detectSandboxSettings()` — Node.js/Python detection  | `sandbox-profile.ts`  | Available for entry-point detection                      |

### 6.3 Sandbox Infrastructure Findings (Relevant to Reproduction Harness)

- `DockerSandbox.run({ workspacePath, command, image, network, timeoutMs, memoryLimit, cpuLimit, pidsLimit })` runs arbitrary commands inside a container mounting the workspace
- Network: `'bridge'` for install (can reach registry); `'none'` for tests
- `.git` dir mounted read-only inside container — repo code cannot modify push targets
- Resource limits: `--memory 1g`, `--cpus 1.0`, `--pids-limit 100`, `--cap-drop ALL`, `--security-opt no-new-privileges`, `--tmpfs /tmp`
- `removeRunContainers(runId)` cleans up by label after run
- Docker unavailability detected: `docker.unavailable(image)` returns descriptive string or `null`

---

## 7. Integration Gaps

| Gap   | Location                                                         | Severity | Resolution                                           |
| ----- | ---------------------------------------------------------------- | -------- | ---------------------------------------------------- |
| GAP-1 | `scanSourceCode()` never called from worker                      | Critical | C-1: wire into `securityScanStep`                    |
| GAP-2 | No API route for code vulnerability healing                      | Critical | C-2: add `POST /code-vulnerabilities/:findingId/fix` |
| GAP-3 | `enqueueGraphStep` can't pass `codeVulnerabilityRepair`          | Critical | C-3: extend parameter                                |
| GAP-4 | `graphStep` doesn't parse `codeVulnerabilityRepair` from payload | Critical | C-5: add parse + SHA validation                      |
| GAP-5 | `QueuedRunInput` missing `codeVulnerabilityRepair` field         | Critical | C-4: extend interface                                |
| GAP-6 | Finding status never updated on run completion                   | High     | C-7: hook into `markFinished` and `settleHitlMerge`  |
| GAP-7 | `GET /vulnerabilities` omits M3-2 fields                         | Medium   | C-6: expose `cweId`, `reproduced`, `oracleStatus`    |
| GAP-8 | `runReproductionCheck` uses static fixture                       | Resolved | Q5 (Option A): reproduction moved to worker          |
| GAP-9 | OSV lifecycle: `markFindingFixed` never called                   | High     | Q4 fix: hook into `settleHitlMerge` for OSV too      |

---

## 8. Implementation Changes

### 8.1 Change Summary

| ID            | Change                                                                                       | File                                     | Est. lines |
| ------------- | -------------------------------------------------------------------------------------------- | ---------------------------------------- | ---------- |
| C-1           | Integrate `scanSourceCode()` into `securityScanStep`                                         | `server/security/scan.ts`                | ~60        |
| C-2 (revised) | Add `POST /repositories/:id/code-vulnerabilities/:findingId/fix`                             | `server/api/routes/security.ts`          | ~80        |
| C-3           | Extend `enqueueGraphStep` with `codeVulnerabilityRepair`                                     | `server/api/services/jobs.ts`            | ~10        |
| C-4           | Extend `QueuedRunInput` + `createQueuedRun`                                                  | `server/api/services/webhookStore.ts`    | ~20        |
| C-5           | Parse `codeVulnerabilityRepair` in `graphStep` + SHA validation                              | `server/worker/index.ts`                 | ~25        |
| C-6           | Expose M3-2 fields in `GET /vulnerabilities` response                                        | `server/api/routes/security.ts`          | ~10        |
| C-7 (revised) | Lifecycle hooks: `markFindingFixed` in `settleHitlMerge`; `markFindingStatus` on run failure | `server/worker/index.ts` + `scan.ts`     | ~50        |
| C-8           | Wire `codeScan` dep in server bootstrap                                                      | `server/api/server.ts`                   | ~15        |
| C-NEW         | `runWorkerReproductionCheck()` — worker-side repository reproduction                         | `server/security/worker-reproduction.ts` | ~200       |

### 8.2 Detailed Changes

#### C-1: Integrate Code Scanner into `securityScanStep`

**File:** `server/security/scan.ts`

Add optional `codeScan` to `ScanDependencies`:

```typescript
readonly codeScan?: {
  listFiles(input: { installationId: string; owner: string; name: string; ref: string }): Promise<string[]>
  getFileContents(input: { installationId: string; owner: string; name: string; path: string; ref: string }): Promise<string | null>
}
```

After OSV scan in `scanRepository()`, if `deps.codeScan` exists:

1. `listFiles()` at `headSha` → filter to supported extensions (`.ts`, `.js`, `.mjs`, `.cjs`)
2. `scanSourceCode()` with file contents (via `getFileContents`)
3. For each `high`-confidence finding: `store.upsertCodeFinding()`
4. For each `medium`-confidence finding: `logger.debug()` only — not stored
5. Return updated counts

**Bounds:** Existing cap `MAX_FILES=100`, `FETCH_CONCURRENCY=10` applies. Opt-in via `codeScan` dep presence.

**OSV unchanged:** `scanRepository()` body is not modified. Code scan runs after OSV as an additive step.

#### C-2 (revised): Add `POST /repositories/:id/code-vulnerabilities/:findingId/fix` Route

**File:** `server/api/routes/security.ts`

**Logic (no oracle call in API):**

1. Auth: same pattern as OSV route
2. Load finding — verify `cweId` is set (confirms code finding)
3. Status guard: reject `'fixing'` (return existing runId), `'fixed'`, `'ignored'`
4. Duplicate guard: 3-open-runs limit (same as OSV route)
5. Build `CodeVulnerabilityRepair` from finding (`findingId`, `targetSha`, `affectedFile`, `affectedLine`, `advisoryId`)
6. `createQueuedRun({ ..., codeVulnerabilityRepair })`
7. Update finding: `status = 'fixing'`
8. Return `{ runId, status: 'queued' }` — 201

**Idempotency key:** `code-security:<findingId>:<scannedSha>`

**Fail table (at the API level):**

| Condition                        | HTTP response               |
| -------------------------------- | --------------------------- |
| Finding not found                | 404                         |
| Already `'fixing'`               | 200 — return existing runId |
| Already `'fixed'` or `'ignored'` | 409                         |
| 3 open runs                      | 429                         |
| Queued successfully              | 201                         |

> [!IMPORTANT]
> The API never calls `runReproductionCheck()`. Reproduction happens inside the worker's Docker sandbox after the run is dequeued. If reproduction fails (not_reproduced, inconclusive, error, unsupported), the worker marks the run `'failed'` and reverts the finding to `'open'`.

#### C-3: Extend `enqueueGraphStep`

**File:** `server/api/services/jobs.ts`

Add `codeVulnerabilityRepair?: CodeVulnerabilityRepair` as final parameter. Include in job JSON payload.

#### C-4: Extend `QueuedRunInput` and `createQueuedRun`

**File:** `server/api/services/webhookStore.ts`

Add `codeVulnerabilityRepair?: CodeVulnerabilityRepair` to `QueuedRunInput`. Pass through to `enqueueGraphStep`. Kind detection: `code-security:` prefix → `'security'`.

#### C-5: Parse `codeVulnerabilityRepair` in `graphStep`

**File:** `server/worker/index.ts`

After existing `vulnerabilityRepair` parsing block (~line 285):

```typescript
const codeVulnerabilityRepair =
  typeof payload === 'object' && payload !== null && 'codeVulnerabilityRepair' in payload
    ? CodeVulnerabilityRepairSchema.parse(payload.codeVulnerabilityRepair)
    : undefined
if (codeVulnerabilityRepair && codeVulnerabilityRepair.targetSha !== run.baseSha)
  throw new Error('Code vulnerability repair targetSha does not match the queued run baseSha')
```

Extend `executionRun` construction:

```typescript
: codeVulnerabilityRepair
  ? { ...run, defaultBranch: codeVulnerabilityRepair.targetBranch,
      kind: 'security' as const, codeVulnerabilityRepair }
  : run
```

Then, **before** calling `createRunProviders()`:

```typescript
if (executionRun.codeVulnerabilityRepair) {
  const reproResult = await runWorkerReproductionCheck(
    workspacePath,
    executionRun.codeVulnerabilityRepair,
    docker,
  )
  if (reproResult.status !== 'reproduced') {
    await deps.securityStore.markFindingStatus(
      executionRun.codeVulnerabilityRepair.findingId,
      'open',
    )
    await deps.markFinished(runId, 'failed' /* ... */)
    return
  }
  await deps.securityStore.markFindingReproduced(executionRun.codeVulnerabilityRepair.findingId)
}
```

**Security:** SHA validation prevents replay against a different commit.

#### C-6: Expose M3-2 Fields in `GET /vulnerabilities`

**File:** `server/api/routes/security.ts`, response mapping

Add to each row:

```typescript
cweId: r.cweId ?? undefined,
reproduced: r.reproduced ?? false,
oracleStatus: r.oracleStatus ?? undefined,
```

No contract change needed — `SecurityFindingSchema` already has these as optional.

#### C-7 (revised): Finding Lifecycle Hooks

**File:** `server/security/scan.ts` — new `SecurityStore` method:

```typescript
markFindingStatus(findingId: string, status: 'open' | 'reproduced'): Promise<void>
```

**File:** `server/worker/index.ts` — after `markFinished()`:

```typescript
if (executionRun.codeVulnerabilityRepair) {
  const { findingId } = executionRun.codeVulnerabilityRepair
  if (status === 'failed') {
    await deps.securityStore.markFindingStatus(findingId, 'reproduced')
  }
  // 'succeeded' → markFindingFixed called in settleHitlMerge (not here)
  // 'awaiting_hitl' → no change; finding stays 'fixing'
}
```

**File:** `settleHitlMerge()` in `server/worker/runs.ts` (or its caller):

```typescript
// After confirming PR merged:
if (run.codeVulnerabilityRepair?.findingId) {
  await securityStore.markFindingFixed(run.codeVulnerabilityRepair.findingId)
}
// Also for OSV findings (Q4 fix):
if (run.vulnerabilityRepair?.findingId) {
  await securityStore.markFindingFixed(run.vulnerabilityRepair.findingId)
}
```

**Invariants:**

- `awaiting_hitl` → finding stays `'fixing'` (not `'fixed'` until PR merges)
- `failed` → code finding reverts to `'reproduced'` (retry allowed, not `'open'`)
- `failed` → OSV finding reverts to `'open'` (no prior reproduction step)
- `inconclusive`/`error` oracle → sandbox `'error'` → run `'failed'` → code finding back to `'reproduced'`

#### C-8: Wire `codeScan` Dep in Server Bootstrap

**File:** `server/api/server.ts` (or equivalent registration point)

Provide `codeScan.listFiles` and `codeScan.getFileContents` from the existing GitHub App client, mirroring how `github.getFileContents` is currently wired for lockfile reading.

#### C-NEW: `server/security/worker-reproduction.ts`

New file (~200 lines). Implements `runWorkerReproductionCheck()` as described in Section 3.

Depends on:

- `DockerSandboxProvider` (or the Docker client directly)
- `CodeVulnerabilityRepair` from `@adamant/contract`
- `detectSandboxSettings()` from `sandbox-profile.ts` (for entry-point detection)
- `DEV_INPUTS` from `oracle.ts` (re-exported for use here; never logged to agent)

**HELD_OUT_INPUTS must not be referenced in this file.** Only `DEV_INPUTS` are used in pre-repair reproduction.

---

## 9. Database Schema Changes

**None required.** Migration `0021_traversal_oracle.sql` already added all needed columns:

- `cwe_id text`
- `reproduced boolean NOT NULL DEFAULT false`
- `oracle_status text` with CHECK constraint
- `security_findings_cwe_idx`

> [!IMPORTANT]
> Run `pnpm --filter @adamant/server db:generate` before any implementation commit. Must report "No schema changes, nothing to migrate 😴". If it generates a new file, something is wrong with schema drift.

---

## 10. Integration Tests — Full Strategy

### 10.1 New File: `tests/api/code-security-routes.test.ts`

| ID   | Scenario                                                                  | Expected outcome                                             |
| ---- | ------------------------------------------------------------------------- | ------------------------------------------------------------ |
| T-1  | CWE-22 scanner finds high-confidence pattern                              | `upsertCodeFinding` called; finding in DB with `cweId`       |
| T-2  | Medium-confidence finding not persisted                                   | `upsertCodeFinding` NOT called; diagnostic log emitted       |
| T-3  | `GET /vulnerabilities` returns code findings with M3-2 fields             | `cweId`, `reproduced`, `oracleStatus` present                |
| T-4  | `POST /code-vulnerabilities/:id/fix` — 201 queued                         | Finding `status = 'fixing'`; runId returned                  |
| T-5  | `POST /code-vulnerabilities/:id/fix` — already `'fixing'`                 | 200 + existing runId (idempotent)                            |
| T-6  | `POST /code-vulnerabilities/:id/fix` — already `'fixed'`                  | 409                                                          |
| T-7  | `POST /code-vulnerabilities/:id/fix` — 3 open runs                        | 429                                                          |
| T-8  | `POST /code-vulnerabilities/:id/fix` — wrong repository                   | 404                                                          |
| T-9  | Worker reproduction `reproduced` → repair graph starts                    | `markFindingReproduced` called; repair proceeds              |
| T-10 | Worker reproduction `not_reproduced` → run fails                          | Run `'failed'`; finding reverts to `'open'`; no repair graph |
| T-11 | Worker reproduction `inconclusive` → run fails                            | Same as T-10                                                 |
| T-12 | Worker reproduction `unsupported` (no start script) → run fails           | Same as T-10                                                 |
| T-13 | Worker reproduction `error` (Docker unavailable) → run fails              | Same as T-10                                                 |
| T-14 | Run succeeds → `awaiting_hitl` → finding stays `'fixing'`                 | DB status = `'fixing'`; `markFindingFixed` NOT called yet    |
| T-15 | `settleHitlMerge` called → `markFindingFixed` → `'fixed'`                 | DB status = `'fixed'`                                        |
| T-16 | Run fails during repair (oracle inconclusive) → reverts to `'reproduced'` | DB status = `'reproduced'`; retry allowed                    |
| T-17 | Duplicate prevention: same findingId + SHA                                | Second call returns same runId                               |
| T-18 | `codeVulnerabilityRepair` SHA mismatch in `graphStep`                     | Throws — run fails; finding reverts to `'open'`              |
| T-19 | OSV route unaffected by M3-3 changes                                      | Existing tests pass unchanged                                |
| T-20 | `codeScan` absent → OSV scan proceeds, no code scan                       | No error; OSV results unaffected                             |
| T-21 | OSV `settleHitlMerge` calls `markFindingFixed`                            | OSV finding `status = 'fixed'`                               |
| T-22 | OSV run fails → finding reverts to `'open'`                               | DB status = `'open'` (not `'reproduced'`)                    |

### 10.2 New File: `tests/security/worker-reproduction.test.ts`

Unit tests for `runWorkerReproductionCheck()` using a mock Docker provider:

- Server starts and traversal is demonstrated → `'reproduced'`
- Server starts but traversal is not demonstrated → `'not_reproduced'`
- Docker unavailable → `'error'`
- No `package.json` → `'unsupported'`
- Server poll timeout (10s exceeded) → `'inconclusive'`
- DEV_INPUTS payloads are not in logged output (assert log spy)
- Container always stopped in `finally` even on error

### 10.3 New File: `tests/security/integration.test.ts`

End-to-end tests using `createMemorySecurityStore()` and mock oracle/sandbox:

- Full lifecycle: scan → persist → fix request → worker repro → repair → HITL → `settleHitlMerge` → `fixed`
- Assert `HELD_OUT_INPUTS` not in `getFailureLogs()` output
- Assert oracle `inconclusive` cannot reach `'fixed'`
- Assert `not_reproduced` → finding never enters `'fixing'`

### 10.4 Regression Guard

`tests/api/security-routes.test.ts` (383 lines) must pass unchanged. No existing test file is modified.

---

## 11. Security Boundaries

| Invariant                                              | Mechanism                                                    | M3-3 impact                                       |
| ------------------------------------------------------ | ------------------------------------------------------------ | ------------------------------------------------- |
| `advisory_id NOT NULL`                                 | DB constraint                                                | Synthetic key `CWE-22:<file>:<line>` already used |
| `HELD_OUT_INPUTS` not in repair prompt                 | `getFailureLogs()` only exposes file/line/CWE                | No change                                         |
| `HELD_OUT_INPUTS` not in worker-reproduction           | `worker-reproduction.ts` only uses `DEV_INPUTS`              | **New invariant**                                 |
| `DEV_INPUTS` not logged to agent-visible channels      | Log filter in `runWorkerReproductionCheck`                   | **New invariant**                                 |
| Oracle `inconclusive`/`error` → cannot reach `'fixed'` | `'error'` sandbox verdict → run fails → `'reproduced'`       | No change to existing path                        |
| `not_reproduced` → repair graph never starts           | Fail-closed path in `graphStep` before `createRunProviders`  | **New invariant**                                 |
| HITL approval gate                                     | `claimForMerge` in `runs.ts`                                 | No change                                         |
| No automatic merge                                     | `autoMerge` per user setting                                 | No change                                         |
| Reproduction required before heal                      | Worker fail-closed: run `'failed'` if repro ≠ `'reproduced'` | **New invariant** (Q5)                            |
| Duplicate heal prevention                              | Idempotency key `code-security:<findingId>:<sha>`            | New key prefix                                    |
| OSV scanning unchanged                                 | `scanRepository()` not modified; code scan additive          | Additive only                                     |
| SHA pinning                                            | SHA validation in `graphStep` + idempotency key includes SHA | Existing pattern                                  |
| No repo code outside Docker                            | `runWorkerReproductionCheck` only runs containers            | **New invariant**                                 |
| Workspace read-only during reproduction                | Bind-mount flags: `ro` during repro                          | **New invariant**                                 |

---

## 12. Known Limitations

| Limitation                                                                          | Classification | Deferral                                     |
| ----------------------------------------------------------------------------------- | -------------- | -------------------------------------------- |
| Repository-aware reproduction: Node.js only                                         | By design      | Python, Go, Rust deferred to later milestone |
| Port detection is heuristic (default 3000, then `PORT` env, then first `listen(X)`) | Known          | Improve detection in later milestone         |
| Server startup race: 10s poll; slow starters appear `inconclusive`                  | Known          | Configurable timeout in later milestone      |
| Symlink escape testing: `inconclusive` when Docker filesystem unsupported           | Known          | Never counted as pass                        |
| SHA checkout vs. container start race window                                        | Known          | Cannot be fully eliminated; documented       |
| `markFindingFixed` skipped if worker crashes after `markFinished`                   | Low risk       | Idempotent; re-settling is a no-op           |

---

## 13. Files Changed vs. Unchanged

### Modified

- `server/security/scan.ts` — C-1 (code scan integration), C-7 (`markFindingStatus` method)
- `server/api/routes/security.ts` — C-2 (new route), C-6 (M3-2 fields)
- `server/api/services/jobs.ts` — C-3 (`codeVulnerabilityRepair` parameter)
- `server/api/services/webhookStore.ts` — C-4 (`QueuedRunInput` extension)
- `server/worker/index.ts` — C-5 (parse + SHA validation + reproduction gate), C-7 (lifecycle hooks)
- `server/api/server.ts` — C-8 (codeScan dep wiring)

### New

- `server/security/worker-reproduction.ts` — C-NEW
- `tests/api/code-security-routes.test.ts`
- `tests/security/worker-reproduction.test.ts`
- `tests/security/integration.test.ts`

### Must Not Touch

- `server/security/code-scan.ts` — scanner is complete ✅
- `server/security/oracle.ts` — oracle is complete ✅ (`runReproductionCheck` retained but not used in M3-3 worker path)
- `server/worker/providers.ts` — oracle sandbox already wired ✅
- `server/worker/git-provider.ts` — repair prompt already wired ✅
- `server/worker/runs.ts` — `HealRun` type complete ✅ (only add `findingId` lookup if `settleHitlMerge` is here)
- `packages/contract/src/code-security.ts` — contracts complete ✅
- `server/db/schema/security.ts` — schema complete ✅
- All OSV scanning code paths (`osv.ts`, `upgrade.ts`)
- All existing test files

---

## 14. Phased Checkpoints

### Phase A — Plumbing (no user-visible change)

- [ ] C-3: `enqueueGraphStep` + `codeVulnerabilityRepair`
- [ ] C-4: `QueuedRunInput` + `createQueuedRun`
- [ ] C-5: `graphStep` parse + SHA validation
- [ ] Tests: worker unit tests for `graphStep` with code payload

### Phase B — Scanner integration

- [ ] C-1: `scanSourceCode()` → `upsertCodeFinding()` in `securityScanStep`
- [ ] C-8: Wire `codeScan` dep in server bootstrap
- [ ] Tests: T-1, T-2, T-20

### Phase C — Worker-side reproduction (Q5)

- [ ] C-NEW: `server/security/worker-reproduction.ts`
- [ ] C-5 (continued): reproduction gate in `graphStep` before `createRunProviders`
- [ ] Tests: `tests/security/worker-reproduction.test.ts`, T-9 through T-13

### Phase D — API + healing trigger

- [ ] C-2: `POST /code-vulnerabilities/:id/fix`
- [ ] C-6: M3-2 fields in `GET /vulnerabilities`
- [ ] Tests: T-3 through T-8

### Phase E — Run lifecycle + OSV fix

- [ ] C-7: `markFindingStatus()` new store method (Postgres + Memory)
- [ ] C-7: Completion hooks in `graphStep` and `settleHitlMerge`
- [ ] Q4: OSV `markFindingFixed` in `settleHitlMerge`
- [ ] Tests: T-14 through T-18, T-21, T-22

### Phase F — Integration + regression

- [ ] `tests/security/integration.test.ts`
- [ ] `pnpm test` → 0 regressions
- [ ] `pnpm typecheck`, `pnpm lint`, `pnpm format:check` → all exit 0
- [ ] `pnpm --filter @adamant/server db:generate` → "No schema changes"
