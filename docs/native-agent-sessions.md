# Native workspace sessions

The approved workspace direction uses one Task/Agent/Turn runtime for Codex,
Claude Code, Cursor and Deep Agents. Codex is the first implemented native session
adapter. Claude Code and Cursor are explicit adapter requirements, not currently
registered implementations. The existing read-only workflow harness and the CI
healer keep their separate contracts and publication authority.

The implementation plan and dependent tickets are in this task's
[workspace architecture artifact](/Users/avaish/.traycer/epics/7df11197-21d1-43e0-8dd9-9c54ba9faabc/artifacts/adamant-workspace-architecture/implementation-plan/index.html).

## First implementation slice

`packages/contract/src/workspace-sessions.ts` contains portable session-reference, settings,
approval and event contracts. Host-only interfaces live in
`server/orchestrator/session-harness.ts`. `SessionHarnessRegistry` dispatches only
to registered adapters and rejects unsupported resume, editing or approval modes.
A native session reference includes its harness; it cannot be resumed by a different
provider. No silent provider fallback is performed.

`CodexSessionHarness` drives the installed `codex app-server` using its documented
JSON-lines protocol. It initializes the connection, starts or resumes a native
thread and runs sequential turns. It emits normalized text/item/approval/terminal
events and supports native steering and interruption. It does not read or copy
credentials; the native binary uses its supported local authentication.

An embedding host must validate workspace registration/ownership, acquire its
worktree lock, persist accepted input and save the returned native session reference
before calling `runTurn`. This adapter is an execution port, not an authorization,
persistence or orchestration service. Desktop IPC and Send are not connected by
this slice; Task/Agent/Turn persistence is the next dependency.

## Modes

The composer's Mode pill chooses how a prompt asks the agent to work. The mode is
remembered with the composer and stored on each queued prompt; Send still only
queues, so no mode runs yet. `packages/contract/src/workspace-sessions.ts` defines them:

| Mode       | Sandbox         | What the turn is asked to do                                     |
| ---------- | --------------- | ---------------------------------------------------------------- |
| Agent      | workspace-write | Make the change directly                                         |
| Plan       | read-only       | Investigate and return a plan to approve before any edit         |
| Debug      | workspace-write | Reproduce, log to test hypotheses, fix, remove the logging       |
| Multi-task | read-only       | Propose 2 to 8 independent tasks as JSON for the user to confirm |

Only the sandbox is enforced: `AgentTurnSettings` rejects a writable Plan or
Multi-task turn, and `sessionSettingsForMode` narrows a session to the mode's sandbox
without ever widening it. The instructions in `AGENT_MODE_POLICIES` are guidance a
host prepends to the turn, not a guarantee. A Multi-task reply is read with
`parseTaskSplitProposal`; anything that is not a whole valid proposal is `null`,
and nothing starts until the user confirms the split, one worktree per task.

## Execution and permission boundaries

Settings explicitly select a read-only or writable workspace sandbox, with network
access disabled for the turn. Native approvals are either requested through the
callback or denied. `ask` uses Codex's native `on-request` policy; it does not mean
Adamant intercepts every file edit or every command. Do not map it to a stronger
UI permission promise without implementing that policy.

An absent callback denies approvals. Command approvals include the command and
working directory; file approvals require matching, complete file-change context.
Unsupported stdin, remote-environment, network-policy and wider-root approval
shapes are denied. Unknown native server requests receive an unsupported-method
error. Consumer/persistence failures terminate the session.

Requests, frames, pending work, event backlog, turn output and execution time are
bounded. Turn submission is never automatically retried after an uncertain native
response. Cancellation asks the native turn to stop and uses process cleanup as a
fallback. On macOS/POSIX, cleanup waits for the owned process group and escalates
even if its leader has already exited. Processes that deliberately leave that group
require stronger OS supervision; Windows descendant cleanup is not claimed by this
macOS-first slice.

Text deltas retain incomplete token/credential boundaries before redaction. Tool
item content is bounded and marked when truncated. The host must also sanitize
its own persisted and rendered records; transcripts are untrusted content.

A completed native turn means the harness finished. It is not a test result or
permission to publish or merge. No shell/PR/merge tool is added to the existing
local proposal harness by this adapter.

## Verification

Run protocol and registry regression tests with:

```bash
node --experimental-strip-types --test tests/agent/codex-session*.test.ts tests/agent/session-registry.test.ts
```

Run a real installed-binary compatibility smoke without inference or file edits:

```bash
node --experimental-strip-types scripts/smoke-codex-session.mjs
```

The scripted server tests exercise native lifecycle behavior; they do not establish
live model quality or a complete desktop coding workflow. The smoke initializes
app-server and creates a read-only native thread in a disposable directory. It
does not start a model turn.

Repository acceptance also requires `pnpm typecheck`, `pnpm lint`, `pnpm build`
and formatting checks on touched files.

## References

- [Codex app-server](https://developers.openai.com/codex/app-server)
- [Claude Code Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview)
- [Cursor documentation](https://cursor.com/docs)

Use current official interfaces and compatibility fixtures when implementing the
remaining adapters. A provider's session/authentication/approval capabilities must
be checked independently; a shared UI does not make unsupported native features
available.
