# Adamant US-08 Follow-Up — E6-AUD-05 Explicit Row Locking Report

**Finding:** `E6-AUD-05` (Residual duck-typed `'for' in query` fallbacks in `server/worker/runs.ts`)  
**Delivered as:** a focused follow-up to PR #183 (merged to `main` as `d1e82d0`).  
**Date:** 2026-11-29

---

## 1. Change Summary

| Function               | File & Lines                             | Previous Behavior                                                                                                                                                                    | Remediated Behavior                                                                                       |
| :--------------------- | :--------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------- |
| `reclaimExpiredLeases` | `server/worker/runs.ts` (`L488-512`)     | Checked `'for' in query && typeof query.for === 'function'` before calling `.for('update', { skipLocked: true })`, silently falling back to an unlocked `SELECT ... LIMIT` if absent | Invokes `.for('update', { skipLocked: true }).limit(limit)` directly on the Drizzle query builder         |
| `lockRunForMutation`   | `server/worker/runs.ts` (`L856-877`)     | Checked `'for' in selectQuery && typeof selectQuery.for === 'function'` before calling `.for('update')` inside `deferRun` and `setRunKind`                                           | Invokes `.for('update').limit(1)` directly on the Drizzle query builder                                   |
| Regression Suite       | `tests/worker/e6-aud-05-locking.test.ts` | No explicit assertion verifying `.for('update', { skipLocked: true })` / `.for('update')` enforcement                                                                                | Added assertions proving explicit `.for(...)` arguments and fail-closed `TypeError` if `.for()` is absent |

---

## 2. Verification Summary

- Search across `server/`: **0** remaining `'for' in` duck-type patterns.
- Targeted worker suites (`e6-aud-05-locking.test.ts`, `durable-recovery.test.ts`, `fenced-leases.test.ts`): **76 passed, 0 failed** (`US-08 Phase 1 Live Postgres Verification` skipped locally because `ADAMANT_TEST_DATABASE_URL` is unset).
- `pnpm typecheck`, `pnpm lint`, `pnpm format:check`: **PASS** (`exit 0`).
