# Local repository orchestration

Adamant's primary architecture is a local desktop host. Electron owns a long-lived
utility process; that process owns a custom TypeScript task scheduler and SQLite.
Deep Agents is the first harness adapter. Closing a window leaves the host running.
Quitting the application stops active work; reopening retries interrupted tasks from
their committed repository snapshot. Work does not run while the app or machine is off.

This supersedes the hosted-only direction in the original backend documents. The
Hono API, Postgres schema, Graphile Worker and guarded CI healer remain compatibility
components. They are not started by the desktop and are not required for local work.
The deployment Dockerfiles and Compose configuration have been removed. The existing
Docker validation adapter remains confined to the legacy CI healer; local workflows
never invoke it.

## Decisions

| Boundary           | Choice                                                                         | Reason and trade-off                                                                                                          |
| ------------------ | ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| Ownership          | Electron utility process                                                       | Database and model calls survive renderer/window lifetime; crashes do not crash the UI.                                       |
| Durable state      | `node:sqlite`, WAL, exclusive host connection                                  | No local database service or native npm binding. One host owns each state file.                                               |
| Orchestration      | Custom TypeScript scheduler                                                    | Adamant owns dependencies, admission, retries, cancellation and messages independently of the model harness.                  |
| Agent execution    | `AgentHarness.execute(TaskContext)`                                            | Deep Agents provides bounded reasoning/tool loops. Future CLI or SDK adapters implement this port.                            |
| Parallelism        | Four active tasks globally; two per repository by default                      | Independent jobs overlap; slots count cancelled jobs until their execution settles. Per-repository registration accepts 1–16. |
| Collaboration      | Dependency outputs and durable directed messages                               | A task can finish independently. No worker slot is held by a waiting dependency.                                              |
| Workspace          | Detached worktree metadata per task, no checkout filters, pinned committed SHA | Agents never edit the user's checkout. Dirty and untracked files are excluded.                                                |
| Validation         | Candidate diff proposal only                                                   | Local process execution is not equivalent to the removed container isolation. No automatic publish or merge from this path.   |
| Existing heal loop | Retain its deterministic sandbox and tested-head gates                         | Deep Agents scratch trials cannot grant publication authority.                                                                |

## Flow

1. Electron main opens a native repository picker. The renderer cannot register an
   arbitrary filesystem path. The host canonicalizes the Git repository root.
2. An explicit typed IPC call submits a workflow: repository ID, caller-generated
   idempotency key, and up to 32 named tasks. Each task selects a registered harness
   and lists its dependencies. Unknown harnesses, cycles and missing dependencies
   are rejected before state is written.
3. The host resolves committed `HEAD` once. Workflow identity, the SHA, all tasks and
   dependency edges are inserted in one SQLite transaction. Reusing an idempotency
   key returns the same workflow; reusing it with different input is rejected.
4. The scheduler claims runnable tasks within global and repository limits. It
   commits the claim before calling a model, and never holds a database transaction
   across a model call or Git command. Waiting tasks consume no execution slots.
5. Each Deep Agents task gets a detached worktree without materializing a checkout
   (so repository smudge filters cannot execute) and repository reads restricted
   to committed Git objects. It receives bounded completed dependency outputs and
   messages. It can send up to 32 messages, each at most 8,000 characters, to active
   peers within that workflow. Sending acknowledges enqueue, not receipt or reply.
   Running recipients explicitly call `read_messages`; there is no interrupt injection.
6. A task returns a schema-validated summary and optional unified diff. Result and
   status are committed together. Completion wakes the scheduler and unlocks joins.
   SQLite results act as durable handoff artifacts; ephemeral Deep Agents scratch
   is not the workflow's source of truth.
7. A task error retries at most three executions, with exponential delayed wakeups.
   Terminal failure cancels the workflow's other pending and active tasks. Explicit
   cancellation aborts active harness calls and ignores late completions.
8. The UI reads cursor-based event snapshots through IPC. Raw IPC channels, provider
   keys, the SQLite handle and process objects never cross into the renderer.

`repairWorkflow()` provides a deterministic planner: code and test investigators
run concurrently, followed by an integrator that receives both outputs and proposes
a diff. Custom graphs can have more agents and stages. The planner does not let a
model create an unbounded number of billable jobs.

## Lifecycle and failure handling

- **Window closes:** the Electron main process and repository host continue on all
  platforms. Reopening the application focuses or recreates the window.
- **Explicit quit:** stop scheduling, abort active calls, retain retryable tasks and
  close SQLite. The supervisor gives shutdown five seconds before terminating the
  utility process. Durable claims are recovered on the next launch.
- **Utility process crashes:** pending IPC requests fail clearly. Main attempts up
  to three bounded restarts. Running task claims are requeued on opening SQLite;
  an interrupted task at its retry limit fails its workflow. Completed tasks stay
  completed. Retried tasks can repeat model calls; execution is at least once.
- **Two hosts:** SQLite exclusive locking rejects the second writer. Electron's
  application single-instance lock is the first layer; the database is the second.
- **Machine sleeps/offline:** no remote always-on guarantee. A disconnected model
  call fails or times out, consumes its bounded attempt and can retry.
- **Unknown tools:** fail closed. Every model tool invocation is recorded with task
  and workflow IDs, outcome, bounded argument size and elapsed time. Model usage
  is audited. Secret-shaped values are redacted before persistence or tool output.
- **Hung adapters:** adapters must honor `AbortSignal`. The built-in adapter passes
  it to both model invocation and Git commands. The utility-process shutdown
  deadline provides a process-level fallback.
- **Repository worktrees:** retained after task completion for inspection and reuse
  on retries. They consume disk until removed explicitly with `git worktree remove`;
  automatic retention/GC is deferred so completed work is not silently destroyed.

The host stores `orchestrator/state.sqlite` and `orchestrator/worktrees/<task_id>`
under Electron's `app.getPath('userData')`. The database file is mode 0600 and the
created state directory is mode 0700. A specification digest, not an unredacted copy
of the original prompt, supports conflict detection. Schema migrations run atomically and are tracked with SQLite `user_version`.
The unversioned first implementation upgrades in place to schema 2, preserving
workflows, messages and completed results. Databases written by a newer application
version are rejected without rewriting their data.

## Integration surface

`server/orchestrator` owns:

- `contract.ts`: Zod validation, task/context/harness contracts, default repair graph.
- `store.ts`: SQLite state, claims, retry admission, durable messages and event cursors.
- `migrations.ts`: atomic, versioned SQLite schema upgrades.
- `runtime.ts`: event-driven scheduling, execution limits and cancellation.
- `repository.ts`: Git snapshot and detached worktree access with no shell execution.
- `deep-harness.ts`: Deep Agents adapter, tool boundary, model usage and budgets.
- `host.ts`: validated local service operations, independent of Electron and Hono.
- `stdio.ts` and `index.ts`: bounded JSON-lines transport and a headless entry point.
- `public.ts`: the supported embedding and harness-adapter API.

`apps/desktop/src/main/local-host.ts` runs the service in a utility process;
`local-host-client.ts` supervises it. Shared/preload expose only:

- `chooseRepository()` and `listLocalRepositories()`
- `startLocalWorkflow({ repositoryId, idempotencyKey, tasks })`
- `listLocalWorkflows(repositoryId)`
- `getLocalWorkflow(runId, afterSequence?)`
- `cancelLocalWorkflow(runId)`

The existing renderer remains the runtime shell. A repository/task UI can consume
these methods without introducing a loopback HTTP listener. No public endpoint is
opened for desktop orchestration. The existing Hono API keeps its independent
webhook and CLI contracts for users who intentionally run the legacy services.

## Backend operations without a desktop window

Run the same local host directly:

```bash
pnpm --silent --filter @adamant/server start:local
```

This process reads newline-delimited JSON requests from stdin and writes JSON
responses to stdout. It emits `{"type":"ready","protocolVersion":1}` after startup.
No HTTP listener is opened. A supervising application keeps stdin open for the
host's lifetime. EOF stops active work and closes the host. `SIGINT`/`SIGTERM`
abort work, with a five-second process shutdown deadline.

Environment settings:

| Setting                         | Default                       | Meaning                                                                                   |
| ------------------------------- | ----------------------------- | ----------------------------------------------------------------------------------------- |
| `ADAMANT_LOCAL_STATE_DIR`       | `~/.adamant/local-host`       | Absolute directory containing `state.sqlite` and task `worktrees`.                        |
| `ADAMANT_LOCAL_MAX_AGENTS`      | `4`                           | Global active execution limit, 1–32.                                                      |
| `ADAMANT_LOCAL_TASK_TIMEOUT_MS` | `300000`                      | Task deadline, 1 ms–1 hour.                                                               |
| `OPENAI_MODEL`                  | Codex CLI model, else `gpt-6` | Deep Agents uses the Codex CLI login on this machine. The login stays in the CLI's store. |

Electron retains its own user-data state location. To operate the same database
headlessly, set the directory to Electron's `userData/orchestrator` and stop the
desktop host first. Exclusive SQLite ownership prevents two hosts from recovering
the same live tasks. The default directories are separate.

### Choose OpenRouter for a local workflow

In Settings → Providers → OpenRouter, add an account and save its API key.
Adamant checks the key without making a paid model call, encrypts it with the
operating system, and keeps it on this computer. A usable stored account takes
priority over OPENROUTER_API_KEY in the app's environment. Disable or remove
stored accounts to return to the environment key.

Choose OpenRouter in the composer's model picker, search by vendor or model,
and select a tool-capable model. The picker loads OpenRouter's catalog rather
than guessing a default. Model and supported reasoning effort are saved with
each queued prompt and task. Saving, replacing, disabling, or removing an account
updates the local host without a restart. Explicit OpenRouter tasks do not
fall back to another provider. The usage reading shows USD spend and remaining
key credit, when the key has a spending limit.

For a standalone local host, set OPENROUTER_API_KEY and optionally
ADAMANT_OPENROUTER_MODEL, and set "harness": "openrouter" plus "model" on
the task. A task's model wins over the environment default. Run the checked-in
database migrations before starting the updated host; migration
0022_openrouter_task_models adds the task model and effort columns.

OpenRouter calls use that account's credits and send task prompts and requested
repository excerpts to OpenRouter. This is an explicit API provider choice; the
Codex and Claude CLI subscription routes remain available. Desktop keys are not
uploaded to the hosted CI repair service.

Every request has a nonempty string ID and a `request` object. Responses are
`{"id":"...","result":...}` or `{"id":"...","error":"..."}`. IDs must be
unique while a request is pending. Requests are bounded to 1 MiB per line, at most
16 pending operations; responses are limited to 8 MiB. The transport preserves
request IDs when responses finish out of order and respects pipe backpressure.
Oversized lines are discarded through the next newline, allowing framing recovery.
Malformed frames return an error with `id: null`.

Example requests (replace IDs after registration):

```json
{"id":"health","request":{"method":"status"}}
{"id":"repo","request":{"method":"register","directory":"/absolute/path/to/repo","maxAgents":2}}
{"id":"pause","request":{"method":"configure","repositoryId":"<repository UUID>","settings":{"paused":true}}}
{"id":"resume","request":{"method":"configure","repositoryId":"<repository UUID>","settings":{"paused":false,"maxAgents":3}}}
{"id":"repair","request":{"method":"repair","repositoryId":"<repository UUID>","prompt":"Investigate the failing test and propose a fix","idempotencyKey":"repair-001"}}
{"id":"events","request":{"method":"snapshot","runId":"<workflow UUID>","after":0}}
{"id":"quit","request":{"method":"shutdown"}}
```

`status` reports schema version, repository/workflow counts, persisted active and
pending task counts, actual active executions, and the global limit. `configure`
changes repository admission settings persistently: pausing allows current tasks
to finish but prevents further claims. Resuming wakes the scheduler immediately.
Lowering a limit leaves running agents intact and admits new work only when below
the new limit. Paused repositories consume no recurring retry timers.

`snapshot` returns at most 500 events and `nextSequence`. A client passes that value
as `after` to read the next page. Event replay does not require an agent or UI process
to remain connected. Existing `start`, `repositories`, `workflows`, and `cancel`
operations use the same `HostRequest` validation as Electron. `shutdown` belongs to
the headless transport, which acknowledges after the host stops.

For programmatic embedding, import `createLocalHost`, `repairWorkflow` and the
harness contracts from `@adamant/server/orchestrator`. Trusted callers can provide
a harness registry, execution limits and task deadlines. Clients cannot register
executable adapters through the transport. `stop()` is idempotent, aborts in-flight
repository lookups and task calls, and closes SQLite after pending requests settle.
New requests are rejected as soon as shutdown starts.

## Plan and rollout

1. **Foundation, implemented:** local task/harness contracts, validated bounded DAGs,
   SQLite durability, idempotency, concurrency limits, retry and cancellation.
2. **Collaboration, implemented:** directed peer inboxes, dependency handoff results,
   isolated Git snapshots, Deep Agents adapter and per-task usage/tool telemetry.
3. **Desktop ownership, implemented:** utility process, typed IPC/preload,
   crash supervision, background window lifecycle and explicit quit handling.
4. **Verification, completed:** offline real-harness tests; temporary
   Git worktree tests; SQLite recovery/concurrency tests; typecheck, lint, build,
   formatting, existing repair publication regressions and a real Electron utility-process
   smoke test (boot, request/reply, persistence, crash recovery, cancellation and stop).
   Run the latter after building with `pnpm exec electron scripts/smoke-local-host.mjs`.
   These checks use scripted models; no live model quality or packaged installer test is implied.
5. **Separate product scope:** repository/task UI, provider/account configuration,
   checkpointed conversation resume within one task, optional CLI harness adapters,
   worktree retention UI, approved local execution/OS isolation and a validated
   integration bridge for publication. None of these are implied by a candidate
   diff or by a `succeeded` local workflow.

`workflow.succeeded` means all requested agents produced valid outputs. It does not
mean a proposed patch passed tests. Actual model quality, spend and elapsed-time
improvements require a controlled evaluation on the same broken commits; offline
scripted models cannot establish them.

## Sources and adaptation

- [Traycer's public model](https://traycer.ai/about): shared Tasks, artifacts,
  separate worktrees and agent messaging across hosts. Adamant adopts local task
  ownership, durable results and isolation; remote fleet synchronization is deferred.
- [Para's public model](https://docs.paradev.com/superset-model): persistent workspace
  processes, agent lifecycle and integration through branches. Adamant adopts host
  ownership separate from its window; it does not claim to implement Para's terminals.
- [Cursor's planner/worker experiment](https://cursor.com/blog/scaling-agents): clear
  task roles rather than peer coordination through one shared mutable file. Adamant
  uses a bounded deterministic planner and dependency joins, rather than an unbounded
  recursive planner or shared writing branch.
- [Deep Agents customization](https://docs.langchain.com/oss/javascript/deepagents/customization):
  custom tools, middleware and structured output. Deep Agents executes tasks inside
  Adamant's durable orchestration layer; its internal LangGraph is not the desktop scheduler.
- [Electron utility processes](https://www.electronjs.org/docs/latest/api/utility-process):
  a child Node process with message ports, isolated from the renderer lifetime.

These are adaptations of publicly documented behavior. No claim is made about
private implementation details in another product.
