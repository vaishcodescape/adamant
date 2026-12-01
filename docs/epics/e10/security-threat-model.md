# Epic E10 — Security Threat Model

- **Epic:** E10 (`US-01` through `US-11`)
- **Authoritative Base:** `origin/main` @ `d3530ad0c423436bfd9a7704882c1ce14070421c`
- **Branch / Worktree:** `feat/e10-github-app-security-hardening` (`D:\adamant-e10`)
- **Rule Constraints:** Maintain zero unapproved DB schema migrations (`db:generate`: `No schema changes, nothing to migrate`), never weaken existing security invariants, and explicitly document pending decision boundaries (`D-02`).

---

## 1. Protected Assets

| Asset Class                                           | Storage / Lifetime                                                                                               | Sensitivity                                                                         |
| :---------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------- |
| **GitHub App Private Key (`GITHUB_APP_PRIVATE_KEY`)** | Worker environment only                                                                                          | **Critical** — signs RS256 App JWTs (9-minute lifetime) to mint installation tokens |
| **GitHub App Installation Tokens**                    | Worker in-memory `Map` only (5-minute early expiry margin; never persisted in Postgres/checkpoints/logs/sandbox) | **High** — scoped repository read/write access on installed repositories            |
| **`GITHUB_WEBHOOK_SECRET`**                           | API server environment only                                                                                      | **High** — HMAC-SHA256 verification of incoming GitHub webhooks                     |
| **User Session Tokens (`adamant_session`)**           | Client cookie/`safeStorage`; only `SHA-256` `token_hash` stored in `sessions`                                    | **High** — grants authenticated session access to user-permitted repositories       |
| **Sealed Provider Keys (Cursor/OpenRouter/etc.)**     | Sealed in DB / worker memory; API summaries expose email + last 4 chars only                                     | **High** — paid LLM / CLI execution billing & quota                                 |
| **Customer Source Code, Tests & Build Logs**          | Worker bare Git mirrors, ephemeral detached worktrees, bounded DB `triage_results`/`patch_attempts`              | **High** — proprietary IP and CI failure secrets                                    |
| **Immutable Evidence Ledger & Control State**         | Postgres (`sandbox_results`, `pr_publications`, `hitl_decisions`, `approvals`, `audit_events`)                   | **High** — integrity of human review and merge gates                                |

---

## 2. Trust Boundaries

1. **Untrusted Internet / Webhook Ingress -> API Server (`Hono`):**
   - Boundary: `/webhooks/github`, `/auth/*` (`github`, `google`, `cli/start`, `cli/token`).
   - Enforcements: `25 MB` webhook body limit, required `x-github-delivery` + `x-github-event`, constant-time `timingSafeEqual` HMAC-SHA256 verification before JSON parsing, delivery deduplication (`DuplicateDeliveryError`), OAuth PKCE (`S256`) + 15-minute `oauth_states` expiry, per-peer rate limiting ignoring forgeable `X-Forwarded-For` headers (`server/api/middleware/rateLimit.ts`).
2. **Authenticated User Session -> Multi-Tenant Repository / Run APIs:**
   - Boundary: `/runs/*`, `/github/*`, `/repositories/*`, `/credentials/*`, `/settings`.
   - Enforcements: `authMiddleware` (`ADAMANT_SESSION` header or `Bearer` or `adamant_session` cookie — never query params), `accessibleRepositories(db, userId)` excluding suspended installations, `authorizeRunControl` row locking + `mayDecideHitl` check, `If-Match` optimistic locking, reserved `Idempotency-Key` prefixes (`conflict:`, `security:`), strict `execution='local'` isolation on `/publish` and `/events`.
3. **Desktop Electron Renderer -> Main -> Local / Hosted API:**
   - Boundary: Context-isolated `preload` bridge -> `ipcMain` validators -> `local-control` HTTP MCP server bound exclusively to loopback (`http://127.0.0.1:<port>/mcp` / `localhost`, validated in `server/agent/providers/control-env.ts`).
4. **Worker Control Plane -> GitHub / `GitWorkspace` / Model Agent:**
   - Boundary: `createGitHubClient` (worker-only `readGitHubAppConfig`), `GitWorkspace` (`assertAllowed`, `assertPushRefspecs`, `GIT_ASKPASS` isolated in child env with `core.hooksPath=/dev/null`, `GIT_CONFIG_NOSYSTEM=1`), `ALLOWED_DEEP_TOOLS` tool allowlist & LangSmith disabled (`server/agent/deep.ts`), `patchPolicyViolations` / `bounded-patch-policy.ts`.
5. **Worker Host -> Ephemeral Validation Container (`DockerSandbox`):**
   - Boundary: Untrusted repository build/test code (including hostile `postinstall` scripts and symlinks).
   - Enforcements: `--network none`, `--cap-drop ALL`, `--security-opt no-new-privileges`, `--pids-limit 100`, `--user node`, `--memory 1g`, `--cpus 1.0`, `--tmpfs /tmp:rw,noexec,nosuid,size=64m`, validated mount destinations (`ALLOWED_CONTAINER_MOUNT_DESTINATIONS`), isolated `.git` masking/no `GIT_ASKPASS` in container env.

---

## 3. Threat Actors & Attack Surfaces

- **External Unauthenticated Attacker:** Forged webhooks, delivery replay floods, OAuth state/CSRF tampering, login row flooding.
- **Malicious Repository / Dependency Supply Chain:** Hostile `.git/hooks`, malicious `postinstall` script reading `GIT_ASKPASS` or `.git/config`, symlink traversal (`..readme.txt` vs `../../etc/passwd`), fork PR CI failures masquerading as default-branch red builds, prompt injection inside CI logs / test titles, secret exfiltration via git error messages or patch diffs.
- **Cross-Tenant / Revoked Authenticated User:** Accessing/controlling another organization's repositories, hijacking `conflict:`/`security:` reserved queues, exercising HITL decisions after installation suspension.
- **Compromised / Confused Model Output:** Weakening tests (`test.skip`, test deletion), editing `.github/workflows/`, leaking secret patterns, pushing to non-`adamant/*` refs, calling undeclared tools, triggering SSRF against cloud metadata endpoints (`169.254.169.254` / IPv6 loopback / HTTP downgrade).

---

## 4. Existing Controls & Identified Hardening Gaps (E10 Scope)

| Surface                                                       | Existing Control                                                                                                                                                         | Hardening Target in E10 (`US-01`..`US-11`)                                                                                                                                                                                                  |
| :------------------------------------------------------------ | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **GitHub App Permissions & Token Scoping (`US-01`, `US-02`)** | Installation tokens minted in worker closure (`github.ts`) with 5-minute expiry margin & App JWT (`RS256`, 540s).                                                        | Audit & document minimal App permission profile; support explicit repository/permission scoping when minting installation tokens and force cache eviction on HTTP `401` revoked-token responses (`US-01`, `US-02`).                         |
| **Webhook Security (`US-03`)**                                | Timing-safe `sha256=` HMAC check, `25 MB` cap, unique delivery deduplication (`DuplicateDeliveryError`), `failedOnDefaultBranch` fork guard.                             | Expand adversarial tests for raw-body signature mismatch, missing headers, malformed JSON, duplicate replays, suspended/fork events, and oversized/unknown event rejection.                                                                 |
| **Authorization & Tenant Isolation (`US-04`, `US-05`)**       | `accessibleRepositories`, `visibleRun`, `mayDecideHitl`, `authorizeRunControl` row lock + ownership checks.                                                              | Ensure suspended installations fail closed across ALL control paths (including `createdByUserId` checks when installation is suspended/missing), UUID validation before queries, and strict cross-repo data isolation tests.                |
| **SSRF & Untrusted Metadata (`US-06`)**                       | `openrouter.ts` enforces `redirect: 'error'` + 4 MB cap; `control-env.ts` pins loopback MCP URL; `github.ts` enforces `assertSha` & `parsePositiveIntId`.                | Reject unsafe `apiBaseUrl` / metadata/private IP/HTTP-downgrade URLs unless explicitly opted into TLS/test host rules; enforce non-following redirects on authenticated GitHub REST `call()` and validate untrusted webhook/git metadata.   |
| **Secret Leakage (`US-07`)**                                  | `redactText()` masks 5 token shapes (`gh*`, `sk-`, PEM, Bearer) across telemetry/PRs; git uses ephemeral `GIT_ASKPASS` env without writing tokens into `.git/config`.    | Expand `redactText()` to cover URL-embedded credentials (`https://user:secret@...`), Postgres URLs, `xoxb-`/`npm_` tokens, env key=value assignments, and redact `GitWorkspace` command errors (`GitCommandError`) and active token values. |
| **Model Context Privacy (`US-08`)**                           | Bounded source windows (`server/agent/sources.ts`), `LOG_TIMEOUT_MS` / tail caps, LangSmith tracing disabled, provider keys kept out of prompts/checkpoints.             | Formalize & test model-context privacy boundary specification (what crosses provider boundary, redaction before egress, opt-out/configuration knobs, provider assumptions).                                                                 |
| **Sandbox & Abuse Limits (`US-09`, `US-10`)**                 | Hardened `DockerSandbox`, `patchPolicyViolations`, per-user rate limiters (`10` burst / `2` min), body caps (`4 KB`–`1536 KB`), `ABANDONED_RUN_AGE_MS`, `MAX_PAGES=100`. | Verify container mount/env/privilege/network isolation & fail-closed cleanup tests plus rate limit, eviction (`DEFAULT_MAX_CLIENTS`), idempotency abuse, and cancellation boundaries.                                                       |
| **Pending Decision Flag (`D-02` / `BL-F02`)**                 | `server/worker/runs.ts` (`autoMerge`) & `users.autoMerge` column default to `true` when an org repo or non-signed-in owner has no user setting override.                 | **Explicitly preserved under Governance Rule (`D-02`)** while keeping local runner & security/conflict runs fail-closed in `awaiting_hitl`; changing `users.autoMerge` DB default remains deferred pending team sign-off.                   |

---

## 5. Test Strategy & Scope Limitations

- **Incremental Story Strategy (`US-01`..`US-11`):** Each hardening control is paired with fail-closed regression tests under `tests/security/` and `tests/worker/` / `tests/api/`, validated immediately alongside `pnpm typecheck`, `eslint`, and related existing tests (`merge-gate-db`, `github`, `git`, `auth`, `runs`, `webhooks`).
- **Environment Scope Limitation:** On this Windows development host without a running Linux Docker daemon or `ADAMANT_TEST_DATABASE_URL`, live `DockerSandbox` container oracle & live Postgres row-locking/tenant suites run on the `ubuntu-latest` GitHub Actions CI workflow (`Check` job) rather than locally. No Linux Docker or Postgres execution is claimed locally.
