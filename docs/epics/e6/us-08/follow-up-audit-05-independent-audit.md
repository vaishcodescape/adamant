# Adamant US-08 Follow-Up — E6-AUD-05 Independent Audit

**Verdict:** **APPROVED (follow-up to PR #183)**

---

## 1. Independent Verification

1. **Zero Remaining Duck-Typed `.for()` Checks:**
   - Searched `server/` for `'for' in` / `"for" in`: zero matches remain anywhere in `server/`.
   - `assertActiveLease` uses `.for('share')`; `reclaimExpiredLeases` uses `.for('update', { skipLocked: true })`; `lockRunForMutation` (`deferRun`, `setRunKind`) uses `.for('update')`.
2. **Mock Fidelity & Regression Tests:**
   - All existing mocks in `tests/worker/durable-recovery.test.ts` and `tests/worker/fenced-leases.test.ts` already supply `.for()` and continue passing (`76/76` across the three worker suites, including the new locking suite).
   - `tests/worker/e6-aud-05-locking.test.ts` proves both `reclaimExpiredLeases` and `lockRunForMutation` pass the expected lock modes and fail closed (`TypeError`) rather than silently running unlocked reads when `.for()` is missing.
