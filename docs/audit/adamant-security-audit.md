# Adamant — Security Audit

- **Audit Date:** `2026-12-01`
- **Scope:** `server/`, `packages/`, `apps/desktop/` on `origin/main` @ `55719cfd` + open PRs `#190`, `#195`, `#196` (all merged into `main` on `2026-12-01`, after this audit)
- **Methodology:** Source code inspection, test coverage review, CI evidence. No live penetration test performed.
- **Classification:** 🔴 Critical | 🟠 High | 🟡 Medium | 🟢 Low | ℹ️ Informational

---

## 1. Authentication & Authorization

### 1.1 Session Security (`server/api/services/authService.ts`)

| Property                  | Implementation                                                    | Assessment     |
| ------------------------- | ----------------------------------------------------------------- | -------------- |
| Token generation          | `randomBytes(32).toString('base64url')` — 256-bit entropy         | ✅ Secure      |
| Token storage             | SHA-256 hash stored; plaintext never persisted                    | ✅ Secure      |
| Session lifetime          | 30-day rolling window; 180-day absolute maximum cap               | ✅ Appropriate |
| Session revocation        | `revokedAt` timestamp; revoked sessions rejected                  | ✅ Secure      |
| OAuth state parameter     | 32-byte random, spent on first use, 15-minute expiry              | ✅ Secure      |
| PKCE                      | S256 method; code verifier sent once; challenge only stored       | ✅ Secure      |
| `last_used_at` write rate | Throttled to once per 5 minutes to avoid write amplification      | ✅             |
| Session token in URL/logs | Never — header only                                               | ✅             |
| Multi-provider conflict   | `OAuthAccountConflictError` prevents email-based account takeover | ✅             |

**Findings:** No critical authentication vulnerabilities found in `authService.ts`.

### 1.2 GitHub App Token Lifecycle (`server/worker/github.ts`)

| Property                   | Implementation                                                         | Assessment |
| -------------------------- | ---------------------------------------------------------------------- | ---------- |
| Installation token minting | On demand; reused from in-memory cache until near-expiry               | ✅ Secure  |
| Token persistence          | Never stored to database, CLI, Electron, checkpoints, prompts, or logs | ✅         |
| Token scope                | Minted per installation, used only for that installation's repos       | ✅         |

### 1.3 Repository Visibility Isolation (`server/api/services/repositoryAccess.ts`)

```typescript
// accessibleRepositories: joins installations → userIdentities (installation owner OR installer)
// visibleRun: inArray(runs.repositoryId, accessibleRepositories(db, userId))
```

| Property                 | Assessment                                                                 |
| ------------------------ | -------------------------------------------------------------------------- |
| Row-level visibility     | ✅ SQL join enforces installation membership — not just user ownership     |
| Revoked installation     | `WHERE githubInstallations.suspendedAt IS NULL` excludes suspended apps    |
| Co-maintainer visibility | ✅ Runs created by webhooks or co-maintainers visible if same installation |
| Cross-tenant isolation   | ✅ Users cannot see runs from unrelated installations                      |

---

## 2. Patch Policy & Code Integrity Gates

### 2.1 `server/agent/patch-policy.ts` (verified, 790 lines)

The patch policy is a **hard enforcement layer** (not advisory). The following categories of changes are **always blocked**:

| Category                                                                      | Patterns Blocked                                                                                                       |
| ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| CI configuration                                                              | `.github/workflows/`, `.github/actions/`, `.gitlab-ci.yaml`, CircleCI, Buildkite, Travis, Azure Pipelines, Jenkinsfile |
| Test runner config                                                            | `jest.config.*`, `vitest.config.*`, `playwright.config.*`, `.mocharc.*`, `pytest.ini`                                  |
| Lint/format config                                                            | `.eslintrc.*`, `eslint.config.*`, `.prettierrc.*`, `biome.jsonc`, `ruff.toml`, `.golangci.yaml`                        |
| Registry config                                                               | `.npmrc`, `.yarnrc`, `.yarnrc.yml`, `.pypirc`, `pip.conf`                                                              |
| Deploy config                                                                 | `Dockerfile`, `docker-compose.yaml`, `vercel.json`, `netlify.toml`, `fly.toml`                                         |
| TypeScript strict settings                                                    | Regex matching strictness/scope keys in tsconfig                                                                       |
| Test files                                                                    | `/__tests__/`, `*.test.*`, `*.spec.*`, `test_*.py`, `_test.go`, `conftest.py`                                          |
| Skip markers                                                                  | `.skip(`, `.only(`, `xit(`, `xtest(`, `@pytest.mark.skip`, `@unittest.skip`, `t.Skip()`                                |
| Suppressions                                                                  | `eslint-disable`, `@ts-ignore`, `@ts-expect-error`, `# noqa`, `# type: ignore`, `@SuppressWarnings`                    |
| `pytest_collection_ignore` hooks                                              | conftest.py collection hooks that drop tests                                                                           |
| Settings violations (package.json scripts, vitest test block, pytest section) | `settingsViolations()` reads before/after both sides                                                                   |

**Assessment:** ✅ Comprehensive. The policy correctly refuses to let the model weaken validation, suppress linting, redirect registries, or touch CI infrastructure.

### 2.2 `server/agent/tools.ts` — `SecureGitClient`

| Gate               | Implementation                                        | Status |
| ------------------ | ----------------------------------------------------- | ------ |
| Branch restriction | Only `refs/heads/adamant/{runId}` permitted           | ✅     |
| No force-push      | Never called with `--force` or `+refs/`               | ✅     |
| No push to main    | Branch name validated before push                     | ✅     |
| Merge only own PR  | `mergePr` cross-checks publication record             | ✅     |
| Tool allowlist     | Unknown tool names fail closed with `ToolDeniedError` | ✅     |
| Run ID in audit    | Every tool call logged with `runId`                   | ✅     |

---

## 3. Secret Management

### 3.1 `server/shared/redact.ts`

Redaction patterns (applied to all log text, model output, PR bodies, audit event payloads):

| Pattern                                  | Covers                                            |
| ---------------------------------------- | ------------------------------------------------- |
| `/\bgh[pousr]_[A-Za-z0-9]{16,}/g`        | GitHub fine-grained PATs                          |
| `/\bgithub_pat_[A-Za-z0-9_]{20,}/g`      | Classic GitHub PATs                               |
| `/\bsk-[A-Za-z0-9_-]{16,}/g`             | OpenAI / Anthropic keys (`sk-proj-…`, `sk-ant-…`) |
| `/-----BEGIN [A-Z ]*PRIVATE KEY-----…/g` | PEM private keys (multiline)                      |
| `/\bBearer\s+[A-Za-z0-9._-]{12,}/gi`     | Bearer tokens (Authorization headers)             |

**Findings:**

- ✅ Redaction is applied before secrets reach `audit_events`, `tool_invocations`, or PR bodies.
- ✅ Line count is preserved after redaction (secrets replaced with `[redacted]` + newlines) so `file:line` references remain valid.
- ⚠️ The `FORBIDDEN_SECRET_KEYS` list in `docker-sandbox.ts` (env var name blocklist) covers `TOKEN`, `SECRET`, `KEY`, `AUTH`, `PASS`, `PASSWORD`, `CREDENTIAL`, `COOKIE`. This relies on naming conventions; a custom env var with a non-standard name would not be blocked.

### 3.2 Environment Variable Segregation

| Secret                 | Location                       | Assessment                                           |
| ---------------------- | ------------------------------ | ---------------------------------------------------- |
| `OPENAI_API_KEY`       | Worker only (`server/worker/`) | ✅ Never reaches renderer, CLI, Electron, or sandbox |
| GitHub App private key | Worker via env                 | ✅                                                   |
| `DATABASE_URL`         | Server only                    | ✅                                                   |
| Session tokens         | Never in env                   | ✅                                                   |
| Installation tokens    | In-memory worker cache only    | ✅                                                   |

---

## 4. Docker Sandbox Security

### `server/sandbox/docker-sandbox.ts` (764 lines)

| Property                   | Implementation                                                                                                       | Assessment                         |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| Network isolation          | Tests run with `--network=none` (no outbound internet during test phase)                                             | ✅                                 |
| Install phase network      | Docker default bridge (network ON during install)                                                                    | ⚠️ Registry allowlist not enforced |
| Container caps             | No `--cap-add` flags; Docker defaults apply                                                                          | ✅                                 |
| Memory/CPU limits          | Not explicitly set (relies on Docker daemon defaults)                                                                | ⚠️                                 |
| PID limits                 | Not explicitly set                                                                                                   | ⚠️                                 |
| `docker.sock` mount        | Never mounted                                                                                                        | ✅                                 |
| Allowed mount destinations | Allowlist: `/workspace`, `/workspace/.git`, `/adamant-cache`, `/adamant-canary`, `/supervisor/repro-supervisor.mjs`  | ✅                                 |
| Forbidden env keys         | `FORBIDDEN_SECRET_KEYS` block checked before container start                                                         | ✅                                 |
| Container cleanup          | `docker rm -f` on timeout or completion                                                                              | ✅                                 |
| Output buffer limit        | `MAX_BUFFER_BYTES = 512KB` per stdout/stderr                                                                         | ✅                                 |
| Infra failure vs verdict   | Exit code 125 and daemon-unreachable errors correctly classified as `INFRA_FAILURE` (not a verdict on the candidate) | ✅                                 |
| Instance metadata          | `169.254.169.254` block documented but requires manual iptables rule                                                 | ⚠️ Manual                          |

**Findings:**

- 🟠 **B-01 (High):** No network/registry allowlist during install. A malicious or compromised dependency could reach arbitrary internet endpoints during `pnpm install`.
- 🟠 **B-02 (High):** Instance metadata protection requires manual infrastructure setup; not enforced by code.
- 🟡 **Medium:** No explicit CPU/memory/PID limits on containers — relies on Docker daemon host defaults.

---

## 5. CWE-22 Path Traversal Security Oracle

### `server/security/oracle.ts`, `server/security/demonstrate.ts`

| Property                                   | Assessment                                                                              |
| ------------------------------------------ | --------------------------------------------------------------------------------------- |
| Traversal detection via `isSafeFilePath()` | ✅ — Uses `path.relative()` + `fs.realpathSync()` to canonicalize and check containment |
| Symlink escape detection                   | ✅ — `SYM-1` test input, `realpathSync()` resolves symlinks                             |
| Null-byte blocking                         | ✅ — Explicitly tested in demonstration matrix                                          |
| Sibling directory isolation                | ✅ — `../files-evil/secret.txt` access blocked                                          |
| Legitimate access allowed                  | ✅ — `readme.txt` and `..readme.txt` (dot-prefix, not `../`) allowed                    |
| `DEV_INPUTS` / `HELD_OUT_INPUTS` isolation | ✅ — Checked at runtime in `runSecurityDemonstration()`                                 |
| Live HTTP comparison (3-fixture matrix)    | ✅ — vulnerable / weak_prefix / safe                                                    |
| Bounded patch policy integration           | ✅ — Unsafe patch blocked; demonstrates policy gate                                     |

---

## 6. Rate Limiting

| Route            | Limit                                | Implementation                       |
| ---------------- | ------------------------------------ | ------------------------------------ |
| `POST /runs`     | 10 concurrent, 2 per minute per user | `server/api/middleware/rateLimit.ts` |
| Other API routes | Session auth required                | `server/api/middleware/auth.ts`      |

---

## 7. Security Findings Register

| ID     | Severity  | Finding                                                                                                                                 | Recommendation                                                              |
| ------ | --------- | --------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| SEC-01 | 🟠 High   | npm/pnpm registry not allowlisted during sandbox install phase                                                                          | Add container firewall rule or registry proxy allowlist                     |
| SEC-02 | 🟠 High   | Instance metadata endpoint (`169.254.169.254`) protection requires manual iptables rule; not automated                                  | Add infra automation in deployment scripts                                  |
| SEC-03 | 🟡 Medium | No explicit CPU/memory/PID limits on Docker containers                                                                                  | Add `--memory`, `--cpus`, `--pids-limit` to sandbox runs                    |
| SEC-04 | 🟡 Medium | `FORBIDDEN_SECRET_KEYS` env-var blocklist relies on naming conventions — non-standard secret var names pass through                     | Supplement with allowlist approach (only pass explicitly approved env keys) |
| SEC-05 | 🟢 Low    | `auth-db.test.ts:687` concurrent upsert race (pre-existing, not a production vulnerability)                                             | Add test retry annotation                                                   |
| SEC-06 | 🟢 Low    | `code-scan.ts` and `oracle.ts` are tested but `scanSourceCode()` is not called from `securityScanStep` in production (M3-3 Phase B gap) | Implement M3-3 Phase B per approved plan                                    |
| SEC-07 | ℹ️ Info   | No OpenAPI spec for server API; routes documented inline in source only                                                                 | Generate OpenAPI from Hono routes                                           |
| SEC-08 | ℹ️ Info   | Webhook HMAC verified correctly; delivery_id dedup prevents replay — no finding                                                         | Confirmed correct                                                           |
| SEC-09 | ℹ️ Info   | PR merge cross-check (`publishedPrNumber()` vs state) prevents merging unintended PRs                                                   | Confirmed correct                                                           |
| SEC-10 | ℹ️ Info   | Session token hash (`SHA-256`) stored; plaintext never in DB                                                                            | Confirmed correct                                                           |

---

## 8. Summary

| Category                             | Verdict                                                         |
| ------------------------------------ | --------------------------------------------------------------- |
| Authentication                       | ✅ No critical findings                                         |
| Authorization / visibility isolation | ✅ No critical findings                                         |
| Patch policy enforcement             | ✅ Comprehensive and correctly enforced                         |
| Secret masking                       | ✅ Adequate; minor gap in custom env var names                  |
| Docker sandbox isolation             | 🟠 Two high-risk gaps (registry allowlist, metadata protection) |
| CWE-22 oracle                        | ✅ Well-implemented                                             |
| M3-3 production integration          | ⚠️ Phase B+D not implemented — scanner not live                 |
