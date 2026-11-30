# Epic E8 — Final Observability & Operational Intelligence Report

- **Epic:** E8 (`US-01` through `US-09`)
- **Branch:** `feat/e8-observability-operational-intelligence` (base: `origin/main` @ `d3530ad`)
- **Database Schema / Migration Status:** Zero schema migrations (`db:generate`: `No schema changes, nothing to migrate`)
- **Performance Impact (`docs/performance.md`):** Zero extra database queries or synchronous I/O added to run execution or `RunApiStore.detail()`; read-time telemetry reuses single-batch run detail fetches cleanly and leaves `server/agent/` prompt construction untouched.

---

## 1. Architecture & Boundary Adherence

1. **Canonical Contract (`packages/contract/src/observability.ts`, `packages/desktop-contract/src/index.ts`):**
   - Defined strict Zod schemas for `OBSERVABILITY_STAGES` (`12` stages), `CANONICAL_LIFECYCLE_EVENTS` (`37` event types), `FAILURE_CATEGORIES` (`11` categories), `CanonicalTimelineEntry`, `LeaseObservabilityEntry`, `ValidationTelemetrySummary`, `GitPublicationTelemetry`, `FailureClassification`, and `RunObservabilitySummary` (attached as an optional backward-compatible field on `RunDetailSchema` / `ApiRunDetail`).
   - Preserved Electron process boundaries: main process (`apps/desktop/src/main/validate.mts`) validates `observability` cleanly using manual runtime guards without importing `@adamant/contract` or Zod, including `https:` validation on `gitPublication.prUrl`.
2. **Backend Observability & Redaction (`server/api/services/run-observability.ts`, `server/shared/redact.ts`, `server/shared/correlation.ts`):**
   - `server/api/services/run-observability.ts` lives outside `server/agent/`, importing only `@adamant/contract`, `server/shared/`, and sibling `aggregateRunUsage`.
   - `redactTelemetryText()` scrubs secrets, bearer headers, key-value token pairs (`leaseToken=...`, `fenceToken=...`, `apiKey=...`), and caller-supplied token values uniformly across timelines, lease summaries, validation failures, git errors, and failure classifications.
3. **Cross-Layer Correlation (`server/shared/correlation.ts`):**
   - Validates `x-adamant-correlation-id` headers (`[A-Za-z0-9._:-]{1,64}`), rejects newlines and secret-shaped strings, derives `gh-<deliveryId>` webhook trace IDs, and propagates `correlationId` across HTTP run creation/detail headers, Graphile job payloads (`jobs.ts`), Postgres & memory `runStore`, `webhookService` / `webhookStore` / `github.ts`, `server/worker/index.ts`, `providers.ts`, and `worker/recorder.ts` audit events.

---

## 2. Story Verification Matrix (`US-01`..`US-09`)

| Story   | Verification Suite                                                                           | Local Execution Status              | Guarantees Proven                                                                                                                                     |
| :------ | :------------------------------------------------------------------------------------------- | :---------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `US-01` | `tests/api/e8-us01-canonical-events.test.ts`                                                 | `2 / 2` pass                        | Canonical 12-stage lifecycle mapping, legacy `auditEvents` normalization, strict schema enforcement, backward-compatible `RunDetailSchema`            |
| `US-02` | `tests/api/e8-us02-run-timeline.test.ts`                                                     | `4 / 4` pass                        | Monotonic timestamp + tie-break ordering, `recorded_event` vs `inferred_state` provenance separation, zero duplicate inference, bounded cap redaction |
| `US-03` | `tests/worker/e8-us03-lease-observability.test.ts`                                           | `2 / 2` pass                        | Full lease transition lifecycle (`acquired`/`renewed`/`expired`/`reclaimed`/`fenced`/`released`) with zero `leaseToken` or secret leakage             |
| `US-04` | `tests/worker/e8-us04-validation-telemetry.test.ts`                                          | `4 / 4` pass                        | Node/Vitest/Pytest/Mocha count parsing, stage/duration/environment extraction, explicit `complete`/`partial`/`unknown` completeness honesty           |
| `US-05` | `tests/worker/e8-us05-model-telemetry.test.ts`                                               | `3 / 3` pass                        | Model tokens, duration, retries, provider failure classes via `aggregateRunUsage`, preserving `cost.status = 'unavailable'` when pricing is absent    |
| `US-06` | `tests/worker/e8-us06-git-publication-telemetry.test.ts`                                     | `3 / 3` pass                        | Branch, patch apply, commit, remote push/reconcile vs divergence, PR lifecycle & credential-redacted failures                                         |
| `US-07` | `tests/api/e8-us07-failure-classification.test.ts`                                           | `3 / 3` pass                        | Deterministic taxonomy across all 11 categories with explicit `uncertain` / `unclassified` flags on ambiguous or conflicting signals                  |
| `US-08` | `tests/api/e8-us08-correlation-tracing.test.ts`                                              | `4 / 4` pass                        | Validated correlation ID propagation across API `POST /runs`, `GET /runs/:id`, GitHub webhooks, run stores, worker context, and `PostgresRecorder`    |
| `US-09` | `tests/gui/e8-us09-observability-ui.test.tsx` + `tests/electron/validate-run-detail.test.ts` | `1 / 1` GUI + `7 / 7` Electron unit | Non-disruptive `HealSupervisionPanel` operational cards (`heal-observability-panel`), `validate.mts` parsing, https URL enforcement                   |

---

## 3. Repository Check & Test Matrix (Verified After Final Code Edits)

| Command                                                                                                                              | Outcome     | Observed Counts / Honest Environment Notes                                                                                                    |
| :----------------------------------------------------------------------------------------------------------------------------------- | :---------- | :-------------------------------------------------------------------------------------------------------------------------------------------- |
| `node --experimental-strip-types --test tests/api/e8-*.test.ts tests/worker/e8-*.test.ts tests/electron/validate-run-detail.test.ts` | **Passed**  | `32 / 32` passed across `12` suites (`0` failed, `0` skipped)                                                                                 |
| `pnpm test:gui`                                                                                                                      | **Passed**  | `7 / 7` Vitest files, `13 / 13` tests passed (including `heal-surface.test.tsx` & `e8-us09-observability-ui.test.tsx`)                        |
| `pnpm test`                                                                                                                          | **Passed**  | `2,825` tests across `587` suites: `2,817` passed, `0` failed, `8` skipped (POSIX/Docker/local Postgres skips on Windows host without DB URL) |
| `pnpm test:nfr`                                                                                                                      | **Passed**  | `9 / 9` passed (`0` failed, `0` skipped)                                                                                                      |
| `pnpm test:desktop`                                                                                                                  | **Passed**  | `12 / 12` passed (`0` failed, `0` skipped)                                                                                                    |
| `pnpm test:system`                                                                                                                   | **Passed**  | `16 / 16` passed (`0` failed, `0` skipped)                                                                                                    |
| `pnpm test:mocha`                                                                                                                    | **Passed**  | `4` passing                                                                                                                                   |
| `pnpm format:check`                                                                                                                  | **Passed**  | Exit `0`                                                                                                                                      |
| `pnpm typecheck`                                                                                                                     | **Passed**  | Exit `0` across all `5` workspace projects and `tests` tsconfigs                                                                              |
| `pnpm lint`                                                                                                                          | **Passed**  | Exit `0` (`eslint .`)                                                                                                                         |
| `pnpm build`                                                                                                                         | **Passed**  | Exit `0` across all `5` workspace projects                                                                                                    |
| `DATABASE_URL=postgres://unused pnpm --filter @adamant/server db:generate`                                                           | **Passed**  | `No schema changes, nothing to migrate`                                                                                                       |
| Live PostgreSQL & Docker Engine Integration                                                                                          | **CI Gate** | Verified via GitHub Actions `ubuntu-latest` PR CI (`POSTGRES` + `Docker`); unavailable on local Windows host                                  |
