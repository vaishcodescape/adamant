# Adamant — Testing Report

This report covers how Adamant is tested and maps each item of the IT314 testing requirements to
the tests, tools, commands and results. All numbers come from runs on
3 December 2026 (Windows 11, Node 24). The machine-readable reports are in
[`reports/`](reports/).

| Requirement                                    | Status                                                                       | Where                                                                                                        |
| ---------------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Unit testing (Node test runner, Mocha, Vitest) | Done                                                                         | `tests/**/*.test.ts`, `tests/mocha/`, `tests/gui/`                                                           |
| White-box testing                              | Done                                                                         | `*-gaps.test.ts`, `whitebox-*.test.ts`, `tests/electron/main/`, `tests/electron/api-client-contract.test.ts` |
| Code coverage                                  | Measured: see [Coverage](#3-code-coverage) (100% not reached; reasons given) | `reports/coverage-summary.md`                                                                                |
| System testing (black box)                     | Done                                                                         | `tests/system/blackbox-ep-bva.test.ts`                                                                       |
| Acceptance testing                             | Done                                                                         | `tests/acceptance/uat-workflows.test.ts`                                                                     |
| GUI testing                                    | Done                                                                         | `tests/gui/` (Vitest + Testing Library), `tests/e2e/` (Playwright + Electron)                                |
| Mutation testing                               | Done                                                                         | `stryker.config.mjs`, `reports/mutation.html`                                                                |
| Non-functional testing                         | Done                                                                         | `tests/non-functional/`                                                                                      |

## 1. Unit testing — how we did it

Adamant is written in TypeScript, so the unit tests use the JavaScript tools that match each
layer:

| Layer                                                                   | Tool                                                                      | Command             | Tests                                                                   |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------- | ------------------- | ----------------------------------------------------------------------- |
| Server: API, worker, heal agent, security, sandbox, evaluation          | Node's built-in test runner (`node --test`)                               | `pnpm test`         | 2,568                                                                   |
| Desktop main process and preload bridge                                 | Node test runner with an Electron mock (`tests/helpers/electron-mock.ts`) | `pnpm test:desktop` | 45                                                                      |
| Desktop renderer logic (stores, parsers, layout)                        | Node test runner                                                          | part of `pnpm test` | 496                                                                     |
| Core domain invariants (second framework, as the course asks for Mocha) | Mocha + `tsx`                                                             | `pnpm test:mocha`   | 4                                                                       |
| React components                                                        | Vitest + React Testing Library + jsdom                                    | `pnpm test:gui`     | 55                                                                      |
| **Total**                                                               |                                                                           |                     | **3,168**, plus 16 system/acceptance, 9 non-functional and 2 end-to-end |

Rules every unit test follows:

- **No real network or accounts.** GitHub, the model providers, Cursor and OpenRouter are
  replaced with fakes (`t.mock.method(globalThis, 'fetch', …)`, scripted models in
  `tests/helpers/deep-model.ts`). A test that would reach the internet fails instead.
- **Real files and real git where it matters.** Workspace, mirror and patch tests create a
  temporary git repository, so path checks run against a real file system.
- **One behaviour per test, named as a sentence**, for example _“refuses a tracked link that
  points outside the folder”_.
- **Tests run in CI on every pull request** (`.github/workflows/ci.yaml`): every suite on Linux
  (including Docker and Playwright), and the desktop and process tests again on Windows.

## 2. White-box testing

White-box tests are written by reading the code and aiming at its branches: error paths,
limits, retries and every outcome of a decision. Examples:

| File                                                                                                              | What it exercises                                                                                                                                      |
| ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `tests/agent/whitebox-orchestrator-gaps.test.ts`                                                                  | Orchestrator branches: retries, lease loss, incomplete scans, queue refusals                                                                           |
| `tests/worker/codex-orchestrator-gaps.test.ts`, `github-client-gaps.test.ts`, `heartbeat-and-shared-gaps.test.ts` | Worker error paths: GitHub API failures, heartbeat loss, provider fallbacks                                                                            |
| `tests/api/neon-and-server-gaps.test.ts`                                                                          | API server start-up, database pressure, error mapping                                                                                                  |
| `tests/electron/api-client-contract.test.ts`                                                                      | Every request the desktop app sends (method, path, headers, body) and every failure the user sees (401, 409, 5xx with reference, timeout, unreachable) |
| `tests/electron/main/workspace-files.test.ts`                                                                     | File access rules against a real git repo: only saved folders, only files git lists, no `..`, no ignored `.env`, no symbolic link out of the folder    |
| `tests/electron/main/provider-profiles.test.ts`                                                                   | Provider accounts: key validation, encryption-only storage, the 12-account cap, removal and “forget local data”                                        |
| `tests/security/redact-contract.test.ts`                                                                          | Secret redaction at each pattern's edge: the shortest value it must mask and the near miss it must keep (written from the mutants Stryker found alive) |

## 3. Code coverage

Coverage is measured with V8 coverage: **c8** for the Node test runner and **@vitest/coverage-v8**
for the React tests. `scripts/coverage-merge.mjs` merges the three reports into one line
count: a line is covered when any suite runs it.

```sh
pnpm test:coverage            # server + desktop main  -> reports/coverage/node
pnpm test:coverage:renderer   # renderer logic         -> reports/coverage/renderer-node
pnpm test:gui:coverage        # React components       -> reports/coverage/gui
pnpm coverage:merge           # combined               -> reports/coverage/combined/summary.md
```

Combined line coverage (all suites, `docs/testing/reports/coverage-summary.md`):

| Area                                                | Lines covered       | Coverage  |
| --------------------------------------------------- | ------------------- | --------- |
| Server (API, worker, heal agent, security, sandbox) | 41,801 / 48,726     | **85.8%** |
| Shared contracts (`packages/`)                      | 4,311 / 4,317       | **99.9%** |
| Desktop main process + preload                      | 6,108 / 10,636      | **57.4%** |
| Desktop renderer (UI)                               | 6,357 / 18,125      | **35.1%** |
| **All code**                                        | **58,577 / 81,804** | **71.6%** |

Per tool: the Node suites (`pnpm test:coverage`) cover **82.0% of lines and 83.2% of branches**
of the server, contracts and desktop main process; the React tests cover 24.2% of renderer lines.

Coverage added for this submission, where the gaps were largest:

| File                                                                      | Before       | After   |
| ------------------------------------------------------------------------- | ------------ | ------- |
| `apps/desktop/src/main/workspace-files.ts` (file access rules)            | 33%          | 86%     |
| `apps/desktop/src/main/api-client.ts` (every API call)                    | 49%          | 72%     |
| `apps/desktop/src/main/provider-profiles.ts` (provider accounts and keys) | 20%          | 69%     |
| Renderer logic (496 existing tests no report counted before)              | not measured | counted |

### Why coverage is not 100%

We chose not to chase 100% with tests that only execute lines without checking behaviour. The
uncovered code falls into these groups:

- **Desktop UI screens** (terminal, browser pane, theme editor, file explorer). These need a real
  Electron window, a terminal (PTY) or a browser view; they are covered by the Playwright
  end-to-end tests, which V8 coverage does not count.
- **Real external services**: Docker sandbox start-up, Postgres-only queries in
  `server/api/services/runStore.ts`, and the Claude/Codex command-line sign-in flows. These run in
  the Docker and database suites (`pnpm test:docker`, `ADAMANT_TEST_DATABASE_URL`) and in the
  live demo, not in the default run.
- **Defensive branches** for operating-system failures (disk full, process killed) that cannot be
  produced reliably in a test.

## 4. System testing (black box)

`tests/system/blackbox-ep-bva.test.ts` tests the system through its public inputs only, using
three classic black-box techniques:

| Technique                | Test cases                                                                                               |
| ------------------------ | -------------------------------------------------------------------------------------------------------- |
| Equivalence partitioning | GitHub webhook requests: missing signature, malformed hex, wrong HMAC, valid signed delivery             |
| Boundary value analysis  | Patch limits: 0 files (fail), 1 (pass), 3 = max (pass), 4 (fail); 150 changed lines (pass) vs 151 (fail) |
| Decision table           | Workspace edit access × change kind × command/path → allow or deny                                       |
| State coverage           | Every heal run status is accepted; invalid status names are rejected                                     |

## 5. Acceptance testing (user acceptance)

`tests/acceptance/uat-workflows.test.ts` checks the user stories end to end against the API:

| ID    | Acceptance criterion                                                                                                               |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------- |
| AT-01 | A signed failed `workflow_run` webhook queues one heal, and a replayed delivery does not queue a second                            |
| AT-02 | Session authentication protects every route and refuses a bad header even with a valid cookie                                      |
| AT-03 | A locally made patch is accepted only with a matching SHA-256 and within the bounded healing contract, then waits for human review |
| AT-04 | The security pipeline refuses patches that touch CI workflows or package manifests outside the budget                              |
| AT-05 | Provider keys, GitHub tokens and PEM private keys are masked everywhere they could leak                                            |

The same flows were also run by hand against a real GitHub repository (heal → sandbox → pull
request → review → merge), which is what the live demo shows.

## 6. GUI testing

| Kind                                           | Tool                                        | Command         | Tests        |
| ---------------------------------------------- | ------------------------------------------- | --------------- | ------------ |
| Component tests: render, click, type, keyboard | Vitest + React Testing Library + user-event | `pnpm test:gui` | 55           |
| Accessibility (WCAG 2.1 A/AA)                  | axe-core inside the component tests         | `pnpm test:gui` | 0 violations |
| End-to-end on the real Electron app            | Playwright (`_electron`)                    | `pnpm test:e2e` | 2            |

Screens covered by component tests include sign-in, the heal view (timeline, diagnosis, patch,
approve/stop), the security panel (findings, fix, scan again), the repository workspace
(checks, commits, pull requests, errors, signed-out state), the connect-repository dialog
(search, keyboard choice, GitHub App install wait, errors), settings and the composer. The
Playwright tests build and launch the real Electron app and check that it starts with context isolation and
the sandbox on, then sign in, open a heal, approve it, change settings and sign out.

## 7. Mutation testing

Mutation testing checks that the tests would notice a bug: **Stryker** changes the code
(flips conditions, removes calls, changes constants) and runs the tests against each change
(“mutant”). A mutant the tests catch is _killed_.

```sh
pnpm test:mutate          # -> reports/mutation/mutation.html
pnpm test:mutate:redact   # the redactor with its own tests -> reports/mutation/redact.html
pnpm test:report          # copies both, merged, to docs/testing/reports/mutation.html
```

Targets are the security-critical files, where a missed bug matters most. Each runs against the
tests written for it (`stryker.config.mjs`, and `stryker.redact.config.mjs` for the redactor):

| File                                           | Mutants | Killed | Timed out | Survived | Score |
| ---------------------------------------------- | ------- | ------ | --------- | -------- | ----- |
| `apps/desktop/src/main/request-guard.mts`      | 64      | 53     | 7         | 4        | 93.8% |
| `server/api/middleware/auth.ts`                | 56      | 46     | 0         | 10       | 82.1% |
| `server/api/middleware/rateLimit.ts`           | 96      | 74     | 3         | 19       | 80.2% |
| `server/orchestrator/workspace-edit-policy.ts` | 74      | 66     | 3         | 5        | 93.2% |
| `server/shared/redact.ts`                      | 136     | 123    | 6         | 7        | 94.9% |
| **All files**                                  | 426     | 362    | 19        | 45       | 89.4% |

The overall score is **89.4%**, above the 80% target in `stryker.config.mjs` (75% fails the run).

What we learned from it:

- The redactor first scored **22.8%**: the tests that checked it were not in the run, and some of
  its patterns had no test at their limits. `tests/security/redact-contract.test.ts` was written
  from the surviving mutants and raised it to **94.9%**.
- `packages/contract/src/errors.ts` is left out: its tests import it as `@adamant/contract`,
  which resolves outside Stryker's sandbox copy, so no mutant of it can run (it scored 0% for that
  reason, not because the tests miss bugs).
- The 45 survivors left are open in `reports/mutation.html`. Most are in `rateLimit.ts`'s IPv6
  address handling (its tests use IPv4 addresses only) and in error and log message text that no
  test compares. They are the next tests to write.

## 8. Non-functional testing

`pnpm test:nfr` (`tests/non-functional/`):

| Quality            | Test                                                                                            | Result |
| ------------------ | ----------------------------------------------------------------------------------------------- | ------ |
| Performance / load | Concurrent `GET /health` traffic: zero errors, p99 latency under 250 ms                         | Pass   |
| Scalability        | Real-time activity events fanned out to 200 subscribers, with clean unsubscribe                 | Pass   |
| Reliability        | With the database down the API answers 503 and `/health` still works                            | Pass   |
| Reliability        | Lease heartbeat survives intermittent database errors and stops safely when the window runs out | Pass   |
| Robustness         | Streaming redactor keeps its buffer bounded under a single huge chunk                           | Pass   |
| Security (fuzzing) | 50+ path traversal, binary, protected-file and malformed diff inputs are refused                | Pass   |
| Security           | Obfuscated shell publication commands and path-escaping edits are denied                        | Pass   |
| Security           | Malformed webhook bodies and prototype-pollution keys never crash the API                       | Pass   |
| Privacy            | Credentials, bearer tokens and database URLs are scrubbed from logs and errors                  | Pass   |

Further non-functional evidence is in `docs/performance.md` (measured heal timings) and the
security audit in `docs/audit/adamant-security-audit.md`.

## 9. How to reproduce everything

```sh
pnpm install
pnpm test               # unit + white-box + renderer logic
pnpm test:desktop       # desktop main process and preload
pnpm test:mocha         # Mocha suite
pnpm test:gui           # React component + accessibility tests
pnpm test:system        # black-box system + acceptance tests
pnpm test:nfr           # non-functional tests
pnpm test:mutate        # mutation testing
pnpm test:report        # copy coverage, mutation and JUnit reports to docs/testing/reports
pnpm test:e2e           # Playwright end-to-end (builds the app first)
```

## 10. Known gaps

- On Windows, 3 of the 3,064 tests in `pnpm test` fail for reasons outside this report: a
  timing-sensitive Codex protocol test, a process-cleanup test of the local agent harness, and a
  test that reads the machine's own Codex settings. They pass in CI on Linux.
- `reports/junit/node-tests.xml` records 23 failures and 20 skips out of 3,118 tests. It comes
  from `pnpm test:coverage` on Windows, which adds the desktop, system and acceptance suites to
  `pnpm test` and runs everything under coverage, which slows it down. The failures
  are the 3 tests above (the Codex protocol test fails in several of its cases), 30-second
  timeouts in tests that build real git repositories or start Docker (evaluation fixtures, the
  probe harness, the sandbox), and two `EBUSY` errors where Windows had not yet released a
  temporary folder. The same suites pass in CI on Linux (`.github/workflows/ci.yaml`).
- Coverage is below 100% for the reasons in section 3.
- The p99 latency test can fail on a machine that is busy with another heavy job (it failed at
  308 ms once while coverage ran in parallel, and passes when run alone).
- Mutation testing covers five security-critical files; running it on the whole code base takes
  several hours, so other files can be added with `-m <path>`.
