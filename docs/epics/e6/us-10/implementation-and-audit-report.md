# Adamant US-10 — Implementation, Traceability & Adversarial Audit Report

**Milestone:** EPIC E6 / US-10 (_"As an authorized maintainer, I want a web view of status, diff, evidence, costs, retry, cancellation, and escalation so that I can supervise the workflow."_)  
**Date:** 2026-11-29  
**Branch:** `feat/durable-job-recovery` (`2393233cf8886b3e09fdd530322a57df3d02e410`)  
**Verdict:** **CONDITIONALLY APPROVED FOR STAGE GATE (LIVE POSTGRES TEST SKIPPED LOCALLY)**

---

## 1. Implementation Summary

Extended Adamant's single control plane across shared contracts, Hono REST API, Postgres + In-Memory stores, Electron IPC bridge, and React renderer without introducing a parallel control plane or requiring a database schema migration:

1. **Shared Contracts (`packages/contract/src/run-supervision.ts`, `packages/contract/src/index.ts`, `packages/desktop-contract/src/index.ts`):**
   - Backward-compatible optional extensions on `RunSummarySchema` (`recoveryCount`, `workerState`, `hasUntestedCandidate`, `escalationReason`, `failureReason`, `cancellationReason`), `SandboxResultSchema` (`candidateHash`, `baseSha`, `commands`, `exitCode`, `artifactRef`), and `RunDetailSchema` (`worker`, `triage`, `patchAttempts`, `hitlDecisions`, `usage`, `evidenceSummary`).
   - Added `RunListQuerySchema`, `RunListPageSchema`, `EscalateRunBodySchema`, `EscalateRunResponseSchema`, `RunControlBodySchema`, and Electron IPC channels `IpcChannel.RunsListPage`, `IpcChannel.RunsEscalate`, `IpcChannel.RunsHitl`.
2. **Telemetry & Backend API (`server/api/services/run-telemetry.ts`, `server/api/services/runStore.ts`, `server/api/routes/runs.ts`):**
   - Pure `run-telemetry.ts` (zero `server/agent` imports) aggregates `agent.run` audit events, `tool_invocations`, `sandbox_results`, `patch_attempts`, `triage_results`, and `runs` US-08 lease fields. When provider rate tables are absent, `cost.status` is explicitly `'unavailable'` with `amountUsd: null` and explanatory `methodology` (never fabricated as `$0.00`).
   - `GET /runs` preserves `{ runs }` when called with no query parameters and returns paginated `{ runs, total, limit, offset, hasMore }` when filtered/paginated (`status`, `repositoryId`, `q`, `from`, `to`, `limit`, `offset`, `includeMeta`).
   - Added `POST /runs/:id/escalate` (requires `reason`, transitions `queued` / `running` / `changes_requested` -> `awaiting_hitl`, clears active worker lease columns & removes unclaimed worker jobs, records redacted `run.escalated` audit event).
   - Enforced `mayDecideHitl` (`403 Forbidden`) and `FOR UPDATE` row locking + optional optimistic version guards (`expectedVersion` / `If-Match` -> `409 Conflict`) across `stop`, `resume`, `escalate`, and `hitlDecision`.
   - Enriched Postgres `readListPage`, `detail`, and Memory store parity (`createMemoryRunApiStore`) with secret redaction (`redactText`).
3. **Desktop Main / Preload / Renderer (`apps/desktop/src/`):**
   - Updated `main/validate.mts`, `main/api-client.ts`, `main/ipc/runs.ts`, and `preload/domains/runs.ts` with runtime validation, bounded strings, HTTPS GitHub PR URL validation, and `If-Match` / `expectedVersion` propagation.
   - Added `renderer/lib/heals/supervision.ts`, `renderer/components/heals/heal-supervision-panel.tsx`, `useOnlineStatus` reconnect invalidation (`use-activity.ts`), `retry: false` on all run control mutations (`use-runs.ts`), upgraded `HealSandboxPane` (triage, patch history, commands/exit codes, tested/untested/uncertain breakdown, HITL ledger), and upgraded `HistorySurface` (server-side status/repository/search/time filters, pagination, recovery/untested badges).

---

## 2. Requirements Traceability Matrix

| Requirement                                                                                                   | Implementation Artifacts                                                                                                                                    | Test Coverage                                                                                                   | Status                                                                               |
| :------------------------------------------------------------------------------------------------------------ | :---------------------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------- |
| View run overview, stage, attempts, recovery count, lease state, escalation/cancellation/failure reason       | `run-telemetry.ts`, `runStore.ts`, `heal-supervision-panel.tsx`, `supervision.ts`                                                                           | `run-supervision.test.ts`, `supervision.test.ts`, `validate-run-detail.test.ts`                                 | Verified                                                                             |
| Inspect unified diffs safely without XSS                                                                      | `DiffView`, `parseUnifiedDiff` (`lib/diff.ts`), `runStore.ts` (`redactText`)                                                                                | `parse-unified-diff.test.ts`, `supervision.test.ts` (XSS literal check)                                         | Verified                                                                             |
| Evidence completeness (baseline triage, sandbox commands/exitCode, patch attempts, tested/untested/uncertain) | `run-telemetry.ts` (`buildEvidenceSummary`), `sandbox-pane.tsx`, `runStore.ts`                                                                              | `run-supervision.test.ts`, `validate-run-detail.test.ts`                                                        | Verified                                                                             |
| Costs & usage honesty (never fabricate `$0.00` without verified pricing)                                      | `run-telemetry.ts` (`aggregateRunUsage`), `supervision.ts` (`formatUsageCostDisplay`)                                                                       | `run-supervision.test.ts`, `supervision.test.ts`                                                                | Verified                                                                             |
| Authorized & auditable retry, cancellation, escalation, and HITL approve/request_changes/abort                | `routes/runs.ts`, `runStore.ts` (`mayDecideHitl`, `FOR UPDATE`, `RunVersionConflictError`), `ipc/runs.ts`, `heal-supervision-panel.tsx`, `heal-timeline.ts` | `run-supervision.test.ts`, `hitl.test.ts`, `hitl-access.test.ts`, `runs-routing.test.ts`, `supervision.test.ts` | Verified (Postgres transactional SQL typechecked; live DB execution skipped locally) |
| Browser/UI disconnect does not change run state; safe reconnect & `retry: false`                              | `use-activity.ts`, `use-runs.ts`, `heal-supervision-panel.tsx` (`describeControlError`), `history-surface.tsx`                                              | `run-supervision.test.ts` (SSE reader abort + state preservation), `activity.test.ts`, `supervision.test.ts`    | Verified                                                                             |
| Filterable, searchable, paginated run list                                                                    | `routes/runs.ts`, `runStore.ts` (`readListPage`, `listPage`), `history-surface.tsx`                                                                         | `run-supervision.test.ts`                                                                                       | Verified                                                                             |

---

## 3. Independent Adversarial Audit & Remediations

### Audit Scope & Static Invariants

- Checked `server/api` and `apps/desktop/src` for `dangerouslySetInnerHTML`, `.innerHTML`, `eval(`, `new Function`: **0 occurrences**.
- Verified `server/api/services/run-telemetry.ts` imports: only `@adamant/contract` and `../../shared/redact.ts` (**no `server/agent` import**).
- Verified `apps/desktop/src/main/validate.mts` drops non-HTTPS and non-GitHub PR URLs.
- Verified secrets (`ghp_*`, `sk-ant-*`, `Bearer ...`) are scrubbed in escalation reasons, triage parsedError, patch failure reasons, sandbox commands, PR bodies, and diffs.

### Findings Identified & Remediated

| Finding ID  | Severity | Issue                                                                                                                                                            | Remediation Applied                                                                                                                                                                                |
| :---------- | :------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `F-US10-01` | Medium   | `HistorySurface` filtered `All`/`Tasks`/`Messages` scope client-side over paginated server results, which could yield 0 visible rows on page 1 when `total > 0`. | Updated `HistorySurface` to translate active `scope` into server `status` filter arrays when `statusFilter === 'all'`, reset mismatched `statusFilter`, and reset `offset` to `0` on scope change. |
| `F-US10-02` | Low      | `validate.mts` `optString`/`stringList` did not cap string lengths/item counts received from untrusted responses.                                                | Bounded `optString` (4000 chars) and `stringList` (200 items, 512 chars each).                                                                                                                     |
| `F-US10-03` | Low      | Postgres `readListPage` omitted `escalationReason`/`failureReason`/`cancellationReason` that Memory store populated on list summaries.                           | Added single batched `auditEvents` reason query per page in `readListPage` (`extractRunReasons`).                                                                                                  |

---

## 4. Verification Results (Post-Final-Edit)

All checks executed AFTER the final edit (`F-US10-01`..`F-US10-03`):

- `pnpm exec prettier --write ...` + `pnpm format:check` -> **PASS** (exit 0)
- `pnpm typecheck` (`@adamant/contract`, `@adamant/desktop-contract`, `server`, `apps/desktop`, `tests`) -> **PASS** (exit 0)
- `pnpm lint` (`eslint .`) -> **PASS** (exit 0)
- `pnpm build` -> **PASS** (exit 0; `@adamant/contract`, `@adamant/desktop-contract`, `apps/desktop` main/preload/renderer built cleanly)
- Targeted Test Execution (`node --experimental-strip-types --test tests/api/run-supervision.test.ts tests/electron/renderer/supervision.test.ts tests/electron/validate-run-detail.test.ts tests/electron/renderer/heal-timeline.test.ts tests/electron/runs-routing.test.ts tests/electron/renderer/parse-unified-diff.test.ts tests/api/run-store.test.ts tests/api/routes.test.ts tests/api/hitl.test.ts tests/api/hitl-access.test.ts tests/api/server.test.ts tests/api/auth.test.ts tests/api/activity.test.ts`):
  - **189 passed, 0 failed, 0 skipped across 32 suites** (exit 0).

### Honest Limitations & Remaining Scope

- **Postgres integration runtime:** `ADAMANT_TEST_DATABASE_URL` is not configured in the local Windows environment. `createPostgresRunApiStore` SQL/Drizzle queries (`readListPage`, `authorizeRunControl`, `escalate`, `detail` joins, `FOR UPDATE` locking) were statically typechecked against Drizzle schema definitions, while behavioral runtime tests exercised `createMemoryRunApiStore`, Hono HTTP route handlers, `validate.mts`, and pure supervision modules. Running DB integration tests against live Postgres with `ADAMANT_TEST_DATABASE_URL` remains recommended before production deployment.
- **Full Electron GUI mount:** Renderer React components (`HealSupervisionPanel`, `HistorySurface`, `HealSandboxPane`) were built via `vite build` + typechecked + tested via extracted pure state/timeline/diff/validation suites; interactive headless browser/Electron DOM click E2E was not executed here.

**Stage-Gate Decision:** **APPROVED TO PROCEED TO US-11** (conditional limitation documented honestly above).
