# Adamant US-10 — Independent Adversarial Audit

**Gate Status:** **CONDITIONALLY APPROVED (Local checks PASS; Postgres suite pending CI DB)**

---

## 1. Independent Audit Checklist & Adversarial Findings Fixed During Review

1. **Escalation Publishing Race (`E6-AUD-01`):**
   - `guardPublishing` in `server/worker/index.ts` now executes `assertActiveLease(activeLease)` immediately before `findPr`, `push`, `openPr`, and `mergePr`, failing closed with `FencedWorkerError` if `runs.status` transitioned to `'awaiting_hitl'` or lease columns were cleared/superseded between heartbeat ticks.
   - `graphStep` additionally inspects `abortController.signal.reason instanceof FencedWorkerError` so child-process/fetch `AbortError`s triggered by heartbeat abort do not log or overwrite run state on final retry attempt.
2. **Repair Payload Preservation & SHA Integrity (`E6-AUD-02`):**
   - **Adversarial bug caught during self-audit:** Initial fallback reconstruction of `vulnerabilityRepair` / `codeVulnerabilityRepair` in `server/api/services/run-job-payload.ts` populated `targetSha: run.sourceSha`, rendering the downstream `expectedSha !== run.sourceSha` guard redundant on DB fallback rows. Remediated to read `targetSha: finding.scannedSha` so drifted finding SHAs fail closed (`sha_mismatch`).
   - Re-verified `reclaimExpiredLeases`, `runStore.resume`, `sync.retryFailed`, `loadRun`, and `graphStep`: specialized `conflict` and `security` runs fail closed cleanly when metadata is absent or invalid and never downgrade to generic CI runs.
3. **Visibility vs Control Symmetry (`E6-AUD-03`):**
   - `visibleRun` in `server/api/services/repositoryAccess.ts` now filters via `accessibleRepositories(db, userId)`, aligning `GET /runs` and `GET /runs/:id` with `authorizeRunControl` and `mayDecideHitl` while preserving suspended-installation and non-member tenant isolation even for prior creators.
4. **Pagination, Ordering, and PostgreSQL Coverage (`E6-AUD-04`, `E6-AUD-06`):**
   - `runStore.detail` orders `patchAttempts` monotonically by `asc(patchAttempts.attemptNumber)` and uses `.findLast(...)`, eliminating `NULLS LAST` + `.reverse()` inversion for pending attempts.
   - `HistorySurface` filters status dropdown options and query payloads strictly through `resolveHistoryStatusQuery(scope, statusFilter)`.
   - `tests/api/run-supervision-db.test.ts` faithfully skips when `ADAMANT_TEST_DATABASE_URL` is unset and uses no mocks when running against real PostgreSQL.

## 2. Provenance Statement

- All unit/mock/route/renderer assertions passed locally on unmodified-after-edit source.
- Genuine PostgreSQL execution of `tests/api/run-supervision-db.test.ts` is **NOT VERIFIED LOCALLY** (`ADAMANT_TEST_DATABASE_URL` unavailable on host) and requires Ubuntu CI `postgres:16-alpine`.
