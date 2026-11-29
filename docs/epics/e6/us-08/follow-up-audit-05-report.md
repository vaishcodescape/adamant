# Adamant US-08 Follow-Up — E6-AUD-05 Explicit Row Locking Report

**Finding:** `E6-AUD-05` (Residual duck-typed `'for' in query` fallbacks in `server/worker/runs.ts`)  
**PR Isolation Rule:** **DO NOT** alter PR #183 (`origin/feat/durable-job-recovery` @ `2393233`) — deliver as a separate focused follow-up PR after PR #183 merges to `main` (or cleanly split from US-10).  
**Date:** 2026-11-29

---

## 1. Change Summary

| Function               | File & Lines                             | Previous Behavior                                                                                                                                                                    | Remediated Behavior                                                                                       |
| :--------------------- | :--------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------- |
| `reclaimExpiredLeases` | `server/worker/runs.ts` (`L510-530`)     | Checked `'for' in query && typeof query.for === 'function'` before calling `.for('update', { skipLocked: true })`, silently falling back to an unlocked `SELECT ... LIMIT` if absent | Invokes `.for('update', { skipLocked: true }).limit(limit)` directly on the Drizzle query builder         |
| `lockRunForMutation`   | `server/worker/runs.ts` (`L954-977`)     | Checked `'for' in selectQuery && typeof selectQuery.for === 'function'` before calling `.for('update')` inside `deferRun` and `setRunKind`                                           | Invokes `.for('update').limit(1)` directly on the Drizzle query builder                                   |
| Regression Suite       | `tests/worker/e6-aud-05-locking.test.ts` | No explicit assertion verifying `.for('update', { skipLocked: true })` / `.for('update')` enforcement                                                                                | Added assertions proving explicit `.for(...)` arguments and fail-closed `TypeError` if `.for()` is absent |

---

## 2. Verification Summary

- `Select-String` across `server/`: **0** remaining `'for' in` duck-type patterns.
- Targeted worker suites (`e6-aud-05-locking.test.ts`, `durable-recovery.test.ts`, `fenced-leases.test.ts`, `us10-hardening.test.ts`): **86 passed, 0 failed** (`US-08 Phase 1 Live Postgres Verification` skipped locally because `ADAMANT_TEST_DATABASE_URL` is unset).
- `pnpm typecheck`, `pnpm lint`, `pnpm format:check`: **PASS** (`exit 0`).

## 3. Recommended PR Boundary

Keep PR #183 strictly at `2393233cf8886b3e09fdd530322a57df3d02e410` (already reviewed & isolated for US-08). Ship `E6-AUD-05` either as a small standalone follow-up PR targeting `main` immediately after PR #183 merges, or alongside US-10's worker hardening slice (note `reclaimExpiredLeases` also carries `E6-AUD-02`).
