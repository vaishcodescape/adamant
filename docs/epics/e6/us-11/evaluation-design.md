# Adamant US-11 — Measure the System Honestly: Benchmark Design

**Milestone:** EPIC E6 / US-11 (_Measure the System Honestly_)  
**Date:** 2026-11-29  
**Branch:** `feat/durable-job-recovery`

---

## 1. Anti-Vanity Design Principles

To prevent inflated, circular, or unrepresentative metrics:

1. **Zero Simulated Verdicts Inside Measured Components:** Every module under evaluation runs its **real implementation** against real inputs:
   - Track A invokes real `parseFailure()` (`server/agent/triage.ts`).
   - Track B invokes real `patchPolicyViolations()` & `settingsViolations()` (`server/agent/patch-policy.ts`).
   - Track C creates real isolated temporary Git repositories (`git init`, `git add`, `git commit`), applies diffs via real `git apply`, runs real failing & passing test suites via `node --test` subprocesses, and executes the real LangGraph workflow (`compileHealGraph` in `server/agent/graph.ts`).
2. **Adversarial & Legitimate Cases Tested Together:** Track B tests both policy-bypass attempts _and_ safe fixes (measuring Recall AND False-Positive Rate). Track A tests malformed, noisy, secret-bearing, and 120 KB minified-line ReDoS logs alongside standard compiler/test logs.
3. **Strict Provenance Separation:**
   - Offline mode (`mode: 'deterministic_pipeline'`) measures deterministic triage, patch-policy guardrails, and full `compileHealGraph` + Git + test-runner gate behavior using scripted candidate patches.
   - `liveLlmEvaluation.status` is explicitly reported as `'not_measured'` (with `solveRate: null`) whenever no live LLM credential (`--live` + API key) is configured — **scripted pipeline pass rate is never labeled as AI/LLM repair capability**.
4. **Honest Reporting of Known Gaps / Failure Modes:** Any missed pattern, edge case, or unmeasured environment constraint (such as Docker container isolation vs local subprocess tests, or multi-hunk `patchPolicyViolations` blind spots) is surfaced directly in output reports rather than filtered out.
