# Epic E11 — Repair Reviewer Experience Architecture

- **Epic:** E11 (`US-01` through `US-08`)
- **Base Commit (`origin/main`):** `55719cfdfa87543195f69dd37ae74374e9369825` (incorporates E8 observability `#191`, E9 evaluation `#192`, `#189`, `#193`, `#194`)
- **Database Schema Constraint (`D-05`):** Zero new database migrations (`db:generate` remains `No schema changes, nothing to migrate`)
- **Governance Boundary (`D-02`):** Automatic merging is strictly **out of scope**. Every UI, PR body, and review workflow change preserves human-in-the-loop approval via existing authorized endpoints (`POST /runs/:id/hitl`, `POST /runs/:id/escalate`, `POST /runs/:id/stop`, `POST /runs/:id/resume`).

---

## 1. Existing UI & Evidence Architecture Audit

Before designing E11 changes, the following surfaces were audited on `origin/main` (`55719cf`):

### 1.1 Server-Side PR Artifact Generation (`server/agent/pr.ts`)

- `buildPrTitle` and `buildCommitMessage` format redacted titles scoped by `kind` (`ci`, `cd`, `security`, `conflict`).
- `buildPrBody(content: PrContent)` builds the Markdown pull request description across 7 sections: `## Summary`, `## Changes` (via `summarizePatch`), `## Cause`, `## Evidence`, `## Fix`, `## Verified`, `## Not checked`, plus an alert banner (`> [!WARNING] > ### ⚠️ [UNVERIFIED CANDIDATE]`) when `content.unverifiedCandidate` is set.
- **Audit Gaps Identified:**
  1. When `content` carries validation counts, attempt history, or security provenance metadata (`kind`, `unverifiedCandidate`, multiple attempts), reviewers reading the PR body on GitHub cannot easily see the explicit bounded-patch check, attempt progression, or provenance qualifiers in a single scan without reading prose paragraphs.
  2. Incomplete checks (`skipped > 0` or `unverifiedCandidate`) and human-review status (`awaiting_hitl`) can be surfaced even more explicitly as structured checklist/provenance metadata while keeping existing `buildPrBody` contracts backward compatible.

### 1.2 Shared Contracts (`packages/contract` & `packages/desktop-contract`)

- `ApiRunDetail` (`packages/desktop-contract/src/index.ts`, mirroring `packages/contract/src/index.ts`) already supplies rich read-only data from `GET /runs/:id`:
  - `run` (`status`, `kind`, `sourceSha`, `targetBranch`, `version`, `execution`, `recoveryCount`, `workerState`, `hasUntestedCandidate`, `escalationReason`, `failureReason`, `cancellationReason`)
  - `triage` (`RunTriageEvidence`: `category`, `reasonCode`, `filePath`, `lineNumber`, `parsedError`, `failingTests`)
  - `sandboxResults` (`attempt`, `verdict`, `durationMs`, `createdAt`, `candidateHash`, `baseSha`, `commands`, `exitCode`, `artifactRef`)
  - `patchAttempts` (`attemptNumber`, `candidateHash`, `outcome`, `failureReason`, `startedAt`, `finishedAt`, `createdAt`)
  - `latestPatch` (`diff`, `files`, `truncated`)
  - `prPublication` (`number`, `url`, `headSha`, `body`)
  - `hitlDecisions` (`action`, `reason`, `decidedByUserId`, `decidedAt`, `runVersion`, `candidateHash`, `baseSha`)
  - `usage` (`RunUsageSummary`: models, requests, tokens, tools, honest `cost.status` `unavailable | partial | estimated`)
  - `evidenceSummary` (`RunEvidenceSummary`: `testedChecks`, `untestedNote`, `uncertainItems`, `limitations`, escalation/cancellation/failure reasons)
  - `observability` (`RunObservabilitySummary`: `correlationId`, `timeline` with `recorded_event` vs `inferred_state` provenance, `leaseEvents`, `validation` with `completeness: complete | partial | unknown`, `passed`, `failed`, `skipped`, `total`, `stages`, `environment`, `durationMs`, `failureSummary`, `gitPublication`, `failureClassification`, `modelRetries`, `modelFailureClass`)

### 1.3 Desktop Reviewer Workspace (`apps/desktop/src/renderer/components/heals/`)

| Component / Helper            | Current Role                                                                                                                                                                                         | Audited Usability & Evidence Gaps                                                                                                                                                                                                                                                |
| :---------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `heal-surface.tsx`            | Workspace shell combining `HealHeader`, `HealPipelineStrip`, `HealSupervisionPanel`, `HealRail`, `HealSidebar`, and `HealCanvas` (`transcript`, `changes`, `sandbox`, `pull-request`).               | No unified 9-facet reviewer information architecture model; key reviewer signals depend on expanding `Overview & Costs` or visiting three panes.                                                                                                                                 |
| `heal-supervision-panel.tsx`  | Collapsible status bar + action buttons (`Cancel`, `Escalate`, `Retry`, `Approve & Merge`, `Request changes`, `Abort`), `heal-observability-panel`, `ConfirmDestructiveDialog`, and reason `Dialog`. | Defaults to collapsed on clean/awaiting-review runs; `Approve & Merge` confirmation dialog omits active limitation/partial-validation warnings (`cascadeSummary`) and latest HITL ledger context.                                                                                |
| `panes/changes-pane.tsx`      | Renders `DiffFileSection` / `DiffFileHeader` via `parseUnifiedDiff` and `scrollToDiffFile`. Existing diff engine handles hunks and truncation cleanly.                                               | Lacks an upfront patch posture bar (changed-file jump navigation, total additions/deletions, bounded-scope check `<= 3 files` / `<= 150 lines`, protected-file status indicator).                                                                                                |
| `panes/sandbox-pane.tsx`      | Renders `evidenceSummary`, `triage`, `sandboxResults`, `patchAttempts`, `hitlDecisions` in separate lists.                                                                                           | Does not integrate `observability.validation` (`passed / failed / skipped / total`, `stages`, `environment`, `completeness`) or unify attempt history across baseline reproduction + candidate attempts + worker recoveries; partial/failed warnings lack high-salience framing. |
| `panes/pull-request-pane.tsx` | Renders `PrPublication` number, status pill, GitHub link (`externalUrl`), `headSha`, `branch`, and plain-text PR description.                                                                        | Does not display the unified structured **Review Packet** (9 canonical review sections, provenance badges, limitations, security posture, review status) above the raw GitHub PR body.                                                                                           |

---

## 2. Target Reviewer Information Architecture (`US-01`..`US-08`)

E11 builds a single pure view-model builder `buildReviewPacket(detail, repository, kind)` in `apps/desktop/src/renderer/lib/heals/review-packet.ts` (consuming `ApiRunDetail` cleanly with zero duplicated business logic and zero new network/IPC endpoints), rendered cohesively across existing surfaces:

1. **9 Canonical Reviewer Facets (`ReviewPacket`):**
   - `originalFailure` (branch, commit SHA, triage category/reason/location, error snippet, failing tests, baseline failure reason)
   - `reproductionEvidence` (explicit provenance: whether attempt 0 / baseline reproduced the failure, was inconclusive/missing, or used local/mocked telemetry)
   - `candidateAttempts` (chronological correlated attempt entries merging `patchAttempts` + matching `sandboxResults` + recovery count, capped cleanly)
   - `patchDiff` (file list, total additions/deletions, truncation flag, bounded-patch posture `<= 3 files` & `<= 150 lines`, protected-path scan over diff paths)
   - `validationResults` (completeness `complete | partial | unknown`, `passed / failed / skipped / total` test counts, stages, environment, duration, failure summary, tested command list, provenance label)
   - `securityResults` (run `kind` posture e.g. security vs CI/CD/conflict, mandatory HITL review enforcement, untested/unverified candidate flag, protected-file modification audit, secret redaction note)
   - `limitations` (explicit consolidated warnings: `untestedNote`, `partial`/`unknown` validation, `skipped > 0`, `cost.status === 'unavailable' | 'partial'`, `uncertain` failure classification, `latestPatch.truncated`, `report_only` / unsupported scope, local-execution caveat)
   - `finalPr` (PR `#number`, safe `https:` link, `headSha`, `targetBranch`, publication state)
   - `reviewStatus` (current status label, available HITL/control actions, immutable `hitlDecisions` history, optimistic concurrency version `v{run.version}`)

2. **Component & Backend Integration Map:**
   - **`US-01`:** Pure `review-packet.ts` builder + `buildPrReviewChecklist` / additive metadata helper in `server/agent/pr.ts` + compact Review Packet overview integrated cleanly without breaking existing tab layouts.
   - **`US-02`:** Explicit provenance badges (`Recorded Event`, `Inferred State`, `Sandbox Container`, `Local Runner`, `Cost Unavailable`) and honest empty/incomplete indicators wherever telemetry is partial or absent.
   - **`US-03`:** Reuse existing `parseUnifiedDiff` and `DiffFileSection` in `panes/changes-pane.tsx` (zero new diff engine); add a clean summary & file-jump strip (`scrollToDiffFile`) showing totals and bounded/protected-path posture.
   - **`US-04`:** Integrate `ValidationTelemetrySummary` (counts, failures, skips, stages, environment, duration, failure summary) plus per-attempt commands/exit codes/artifacts into `panes/sandbox-pane.tsx`.
   - **`US-05`:** Correlate baseline attempt `0` and candidate attempts `1..N` inside `panes/sandbox-pane.tsx` so reviewers inspect attempt progression, hashes, failure reasons, and worker recoveries in chronological order.
   - **`US-06`:** High-salience alert/limitation callout banner for `failed`, `report_only`, `changes_requested`, `aborted`, `hasUntestedCandidate`, partial validation, skipped tests, and `uncertain` failure classification.
   - **`US-07`:** Strengthen `HealSupervisionPanel` review guardrails: pass active limitations/untested-candidate warnings into `ConfirmDestructiveDialog` (`cascadeSummary` / explicit warning callout) before `Approve & Merge`, require optional vs explicit audit clarity on `Request changes` / `Abort`, and display the latest recorded HITL decision & version right in the review summary.
   - **`US-08`:** Comprehensive Vitest GUI walkthrough simulation tests (`7` walkthrough stages matching `docs/stakeholders/us-04-reviewer-walkthrough-kit.md`), `axe-core` WCAG 2.1 Level A/AA accessibility checks on `HealSurface` / panes / dialogs, and an unexecuted reviewer think-aloud protocol document (`docs/epics/e11/reviewer-think-aloud-protocol.md`) with zero fabricated human results.

---

## 3. Architectural Constraints & Safety Checks

- **Zero Schema Migrations (`D-05`):** All E11 view models derive strictly from existing `ApiRunDetail` fields.
- **Zero New Diff Engine (`US-03`):** Continues using `parseUnifiedDiff` and `DiffFileSection`.
- **Zero Auto-Merge (`D-02` / `US-07`):** Desktop approval only invokes `bridge.hitlDecision(runId, { action: 'approve', expectedVersion })` with explicit confirmation and warning disclosure; external links strictly pass `externalUrl()`.
- **No Unapproved IPC Channels:** Zero additions to `IpcChannel`; `preload` attack surface stays identical.
