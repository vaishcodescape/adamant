# Epic E10 (`US-08`) — Model Context Privacy Specification

This document specifies what repository context and diagnostic data Adamant transmits to external LLM / repair providers, why each element is needed, enforced exclusion boundaries, redaction layers, configuration controls, and honest provider assumptions.

---

## 1. What Is Transmitted & Why

| Data Element                       | Transmitted Scope & Bounds                                                                                                                                                                                             | Purpose                                                                                           | Source Module                                                |
| :--------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------ | :----------------------------------------------------------- |
| **Triaged Failure Context**        | Parsed first error, inferred file/line location, failing test names, and bounded failing log excerpt (`MAX_EXCERPT_CHARS` bounded window).                                                                             | Allows diagnosis of the failing test/build error without transmitting full megabyte CI job logs.  | `server/agent/triage.ts` (`parseFailure`, `describeFailure`) |
| **Log-Referenced Source Excerpts** | At most `3` files (`MAX_FILES = 3`), `±60` lines around stack trace (`MAX_EXCERPT_CHARS = 8,000`).                                                                                                                     | Supplies exact context lines so unified diffs apply cleanly against the base checkout.            | `server/agent/sources.ts` (`readSources`, `describeSources`) |
| **Initial Reproduction Output**    | Bounded stdout/stderr summary (`8,000` chars) confirming local reproduction.                                                                                                                                           | Ground-truth evidence that the reported baseline failure actually occurs on the base SHA.         | `server/agent/deep.ts`                                       |
| **Bounded Tool Observations**      | Explicit agent calls to `list_files` (`400` entries), `read_repo_file` (`400` lines/call, `300`-char line clip), `search` (`120` hits), `try_patch` test output (`8,000` chars), max `24,000` chars per `ToolMessage`. | Iterative verification against failing tests while avoiding uncontrolled whole-repo exfiltration. | `server/agent/repair-tools.ts`, `server/agent/deep.ts`       |
| **Prior Failed Attempt Context**   | Previous candidate diff (`12,000` chars) and validation failure summary (`8,000` chars).                                                                                                                               | Prevents infinite retry loops on identical invalid candidates.                                    | `server/agent/deep.ts`                                       |

---

## 2. Explicit Data Boundaries & Exclusions

1. **Secrets & Credential Files (`server/agent/sensitive-paths.ts`):**
   - `isSensitiveRepositoryFile()` blocks `.env`, `.env.*` (except non-secret `.env.example` / `.env.sample` / `.env.template` / `.env.dist`), `.npmrc`, `.pypirc`, `.netrc`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.kdbx`, SSH private keys (`id_rsa`, `id_ed25519`), `.aws/credentials`, `.docker/config.json`, and `.git/*` across `readSources()`, `list_files`, `read_repo_file`, and `search`.
2. **Git / GitHub / Database / Server Secrets:**
   - GitHub App PEM private key, App JWTs, short-lived installation tokens (`GITHUB_ASKPASS` / `ADAMANT_GIT_TOKEN`), `GITHUB_WEBHOOK_SECRET`, Postgres credentials, and session secrets never enter LLM prompt inputs, LangGraph checkpoints, or `StateBackend` scratch storage.
3. **Telemetry & LangSmith Suppression (`server/agent/deep.ts`):**
   - `deep.ts` explicitly wraps agent execution with `traceable(..., { tracingEnabled: false })`, preventing customer code/diffs from leaking to LangSmith even if tracing environment variables exist.
4. **Tool Argument Persistence Minimality (`server/agent/deep.ts`):**
   - `toolInvocations` audit rows record tool name, argument byte count (`{ bytes }`), outcome, and duration rather than storing full file contents or scratchpad notes.

---

## 3. Redaction Pipeline

Before any failure excerpt, source window, reproduction log, search line, `read_repo_file` slice, or candidate output crosses into or back out of a model prompt, `redactText()` (`server/shared/redact.ts`) scrubs:

- GitHub tokens (`gh[pousr]_*`, `github_pat_*`)
- Provider API keys (`sk-*`, OpenRouter, Anthropic, OpenAI)
- Slack (`xox[baprs]-*`), npm (`npm_*`), AWS Access Key IDs (`AKIA*`)
- PEM private key blocks (`-----BEGIN ... PRIVATE KEY-----`) while preserving exact line numbering in source excerpts
- Bearer headers and URL-embedded credentials (`https://user:secret@...`, `postgres(ql)://user:secret@...`)
- Explicit secret environment assignments (`GITHUB_WEBHOOK_SECRET=`, `ADAMANT_GIT_TOKEN=`, `OPENROUTER_API_KEY=`, etc.)

---

## 4. Configuration & Execution Controls

- **Provider & Model Selection:** Controlled per user / per repository via `HealModelSettings` (`codex`, `claude`, `cursor`, `openrouter`) and `execution` mode (`'worker'` vs `'local'` desktop orchestrator).
- **Per-Run Budget Caps (`server/agent/deep.ts`):** `tries ?? 3` outer attempts (`1` for source-code security repairs), `40` model calls (`maxModelCalls`), `160` graph steps (`recursionLimit`), and max `2` read-only subagent delegations.

---

## 5. Honest Provider Assumptions & Limitations

1. **No Fabricated Zero-Data-Retention Claims:** Once sanitized code excerpts and diagnostics are transmitted to a configured third-party LLM provider endpoint (`OpenAI`, `Anthropic`, `OpenRouter`, or `Cursor`), retention and training policies depend entirely on the customer's configured account/API tier with that provider. Adamant minimizes exposure by bounding context and stripping secrets pre-egress, rather than claiming third-party zero retention by default.
2. **Domain Secrets Without Recognized Shapes:** Custom high-entropy proprietary tokens inside allowed source code files that do not match known secret prefixes or key=value assignment names are not guaranteed to be stripped; repositories must not commit live secrets to tracked source files.
