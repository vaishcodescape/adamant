# Adamant US-12 — Independent Adversarial Audit

**Gate Verdict:** **CONDITIONALLY APPROVED (Local Windows Checks Verified; Dual-Container Linux Docker Pending Ubuntu CI)**

---

## 1. Adversarial Findings & Self-Audit Caught Bugs

1. **Live Checkout Validation Initially Failed Closed on Corrupted Diff Hunk:**
   - When replacing `sandbox.runValidation` mock with `validateCheckoutContainmentOracle` in `server/security/demonstrate.ts`, our initial `validSecurityPatch` diff header (`@@ -1,5 +1,15 @@`) mismatched actual `+` line count (`17` lines), causing `git apply` inside the temp repository to fail and `runWorkflowAndPolicyPhase` to fail closed cleanly (`overallPassed=false`, `validPatchStatus='failed'`, `verificationOutcome='unverified'`, `EXIT_US12=1`).
   - This unintentionally validated our fail-closed gate: broken patches in `tempGitDir` never pass `sandbox.runValidation`. Fixing the diff hunk to `@@ -1,5 +1,17 @@` and storing validation state cleanly in `validationHolder.current` caused the live checkout oracle to pass (`verificationOutcome='verified'`, `oracleVerdict='passed'`).
2. **Negative Checkout Test Verified (`tests/security/us12-demonstration.test.ts`):**
   - Verified directly against a temporary checkout containing a flawed `.startsWith()` containment check: `validateCheckoutContainmentOracle` returned `passed: false`, `verificationOutcome: 'unverified'`, `oracle.verdict: 'failed'`, and `siblingSecretLeaked: true`.
3. **Provenance Boundary:**
   - Local Windows host verified static analysis (`scanSourceCode`), NUL-byte lexical containment (`isSafeFilePath`), Windows directory-junction containment (`SYM-1`), loopback HTTP vs real files, bounded patch policy (`validateBoundedPatch`), HITL (`awaiting_hitl`, `autoMerged: false`), and live checkout module execution.
   - `patch-oracle-docker.test.ts` dual-container root-mount / unprivileged UID `1000` Linux tests were **SKIPPED LOCALLY** on Windows (`3` tests) and require Ubuntu CI (`ADAMANT_REQUIRE_DOCKER=1`).
4. **API-to-Agent Import (`server/api/routes/runs.ts:17`):**
   - Confirmed `readHealCatalog` in `server/agent/heal-models.ts` performs zero LangGraph/agent loop imports, so leaving `heal-models.ts` unmoved preserves minimal PR scope while recommending extraction to `server/shared/heal-models.ts` in a dedicated boundary cleanup PR.
