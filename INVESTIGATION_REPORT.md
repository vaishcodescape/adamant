# Investigation Report: PR #155 - Merge Conflict Retry Bug

## Summary

**Bug**: When an Adamant run initially encounters merge conflicts, but the PR later no longer has conflicts (e.g., user manually resolves them or the base branch changes), Adamant continues retrying and eventually fails with: *"The PR no longer has merge conflicts. Refresh repository activity."*

**Root Cause**: The conflict repair data (`conflictRepair` containing `prNumber`, `sourceSha`, `targetSha`) is captured **once at queue time** and never refreshed on retry. The heal graph retries with stale conflict data, causing `prepareConflictSnapshot` to throw the "no longer has merge conflicts" error, which is treated as a failure and triggers more retries until attempts are exhausted.

---

## Detailed Flow Analysis

### 1. Conflict Detection & Queue (Sync Worker)
**File**: `server/worker/sync.ts:147-170`

```typescript
for (const conflictRepair of await github.conflictingPullRequests({...})) {
  const conflictRun = await store.transaction(async (tx) => {
    const queued = await tx.createQueuedRun({
      runId: newRunId(),
      repositoryId: repositoryRowId,
      sourceSha: conflictRepair.sourceSha,    // ← Captured ONCE here
      idempotencyKey: `conflict:${conflictRepair.prNumber}:${conflictRepair.sourceSha}:${conflictRepair.targetSha}`,  // ← SHAs baked into key
      conflictRepair,                          // ← Full conflictRepair stored
    })
    ...
  })
}
```

- `conflictingPullRequests()` (in `github.ts:548-602`) queries GitHub GraphQL for PRs with `mergeable: CONFLICTING`
- The `sourceSha` and `targetSha` at **that moment** are stored in the run record
- Idempotency key includes both SHAs: `conflict:${prNumber}:${sourceSha}:${targetSha}`

### 2. Run Execution & Conflict Verification
**File**: `server/worker/git-provider.ts:35-44`

```typescript
async fetch() {
  await workspace.init()
  if (context.conflictRepair) await workspace.fetchConflictHistory(context.conflictRepair)
  else await workspace.fetchSha(context.baseSha)
},

async checkout(sha) {
  await workspace.checkout(sha)
  if (context.conflictRepair) await workspace.prepareConflictSnapshot(context.conflictRepair)  // ← Verifies conflicts exist
}
```

**File**: `server/worker/git.ts:267-307` - `prepareConflictSnapshot()`

```typescript
async prepareConflictSnapshot(repair: ConflictRepair) {
  ...
  const result = await this.exec(['merge-tree', '--write-tree', repair.sourceSha, repair.targetSha], { cwd: this.dir })
  if (result.code === 0) {  // ← Exit code 0 = NO conflicts
    throw new Error('The PR no longer has merge conflicts. Refresh repository activity.')  // ← LINE 292-293
  }
  ...
}
```

- `merge-tree --write-tree` returns exit code 0 when there are **no conflicts**
- The error is thrown when the recorded heads (`sourceSha`, `targetSha`) no longer conflict

### 3. Retry Logic (LangGraph)
**File**: `server/agent/graph.ts:7-15`

```typescript
const retryOrGiveUp = (state: AgentState) =>
  state.attemptNumber < state.maxAttempts ? repairStep : 'giveUpNode'
```

- The graph treats **any failure** (including the "no longer has conflicts" error) as a retryable failure
- `attemptNumber` increments, `repairStep` runs again with **same stale `conflictRepair` data**
- No re-validation of PR conflict state occurs before retry

### 4. Retrieve Node - Missing Refresh
**File**: `server/agent/nodes.ts:44-156` - `retrieveNode`

```typescript
retrieveNode: async (state: AgentState): Promise<Partial<AgentState>> => {
  const git = gateway(state)
  const [, logs] = await Promise.all([
    git.fetch(state.repository).then(() => git.checkout(state.baseSha)),
    git.getFailureLogs(),
  ])
  ...
  // NO re-check of GitHub PR mergeable state here
  // NO validation that conflictRepair is still valid
  ...
}
```

- `retrieveNode` fetches logs and checks out the base SHA
- It **does not** re-validate that the PR still has conflicts via GitHub API
- The stale `conflictRepair` from the run record is used throughout the retry

### 5. Retry Failed (Sync Worker)
**File**: `server/worker/sync.ts:360-402` - `retryFailed()`

```typescript
retryFailed(repositoryId, sourceSha) {
  return db.transaction(async (tx) => {
    const [failed] = await tx
      .select({ id: runs.id })
      .from(runs)
      .where(and(eq(runs.repositoryId, repositoryId), eq(runs.sourceSha, sourceSha), eq(runs.status, 'failed')))
      .orderBy(desc(runs.createdAt))
      .limit(1)
      .for('update')
    ...
    // Re-queues the SAME run with SAME conflictRepair data
    await tx.update(runs).set({ status: 'queued', ... }).where(eq(runs.id, failed.id))
    await enqueueGraphStep(tx, failed.id, policy?.modelSettings)
    ...
  })
}
```

- Finds failed runs by `repositoryId` + `sourceSha`
- Re-queues the **same run record** with its original `conflictRepair` data
- No fresh conflict detection occurs

---

## Existing Tests

**File**: `tests/worker/conflict-repair.test.ts:103-117`

```typescript
it('refuses a repair if the recorded heads no longer conflict', async () => {
  const f = await fixture()
  try {
    await f.workspace.init()
    await f.workspace.fetchConflictHistory(f.repair)
    await f.workspace.checkout(f.repair.sourceSha)
    await assert.rejects(
      f.workspace.prepareConflictSnapshot({ ...f.repair, targetSha: f.repair.sourceSha }),  // ← Same SHA = no conflict
      /no longer has merge conflicts/,
    )
  } finally {
    ...
  }
})
```

- Confirms the error is thrown when `sourceSha === targetSha`
- **Does not test** the retry behavior when conflict resolves mid-run

**File**: `tests/agent/heal-loop.test.ts` - Multiple retry tests but none cover conflict repair specifically

---

## Root Cause Statement

> **The `conflictRepair` data (prNumber, sourceSha, targetSha) is captured once during sync and stored in the run record. When the heal graph retries after a failure, it reuses this stale data without re-checking whether the PR still has conflicts via GitHub API. The `prepareConflictSnapshot` call then fails with "no longer has merge conflicts," which the graph treats as a retryable failure, leading to repeated retries until maxAttempts is exhausted.**

---

## Proposed Minimal Fix

### Option A: Refresh Conflict State in `retrieveNode` (Recommended)

Add a GitHub API check in `retrieveNode` (or a new node before `diagnoseNode`) to verify the PR still has `mergeable: CONFLICTING` before proceeding.

**Location**: `server/agent/nodes.ts` - in `retrieveNode` after fetching logs, or a new node between `retrieveNode` and `diagnoseNode`

```typescript
// In retrieveNode, after getting logs but before parsing failure:
if (state.kind === 'conflict' && deps.git.github) {
  const prState = await deps.git.github.pullRequestState({
    installationId: state.repository.installationId,
    owner: state.repository.owner,
    name: state.repository.name,
    prNumber: state.conflictRepair!.prNumber,
  })
  if (prState.mergeable !== 'CONFLICTING') {
    // PR no longer has conflicts - mark as succeeded/aborted instead of failing
    await deps.recorder.audit('run.conflict_resolved', {
      stage: 'retrieve',
      prNumber: state.conflictRepair!.prNumber,
      mergeable: prState.mergeable,
    })
    return { status: 'completed', error: 'Conflict was resolved externally; no repair needed.' }
  }
}
```

### Option B: Catch Error in `prepareConflictSnapshot` and Mark Run Complete

Modify the graph to catch the specific "no longer has merge conflicts" error and transition to a terminal state instead of retrying.

**Location**: `server/agent/graph.ts` - in the conditional edge after `retrieveNode`

```typescript
.addConditionalEdges('retrieveNode', (state: AgentState) => {
  if (state.status === 'failed') {
    // Check if failure is due to resolved conflict
    if (state.error?.includes('no longer has merge conflicts')) {
      return 'giveUpNode'  // Or a new 'conflictResolvedNode'
    }
    return END
  }
  return repairStep
})
```

### Option C: Refresh Before Each Retry in Sync's `retryFailed`

Before re-queuing a failed conflict run, re-run `conflictingPullRequests` to verify the PR still conflicts.

**Location**: `server/worker/sync.ts:360-402` - in `retryFailed`

```typescript
retryFailed(repositoryId, sourceSha) {
  return db.transaction(async (tx) => {
    const [failed] = await tx
      .select({ id: runs.id, conflictRepair: runs.conflictRepair })
      .from(runs)
      .where(and(eq(runs.repositoryId, repositoryId), eq(runs.sourceSha, sourceSha), eq(runs.status, 'failed')))
      .orderBy(desc(runs.createdAt))
      .limit(1)
      .for('update')

    if (!failed?.conflictRepair) return null

    // NEW: Re-check GitHub for current conflict state
    const github = createGitHubClient(config)
    const conflicts = await github.conflictingPullRequests({
      installationId: failed.installationId,
      owner: failed.owner,
      name: failed.name,
    })
    const stillConflicts = conflicts.some(c => c.prNumber === failed.conflictRepair.prNumber)

    if (!stillConflicts) {
      // Mark as succeeded instead of retrying
      await tx.update(runs).set({ status: 'succeeded', ... }).where(eq(runs.id, failed.id))
      return null
    }
    ...
  })
}
```

---

## Recommended Approach: Option A

**Option A** is the cleanest because:
1. It validates at the start of each attempt (not just on retry)
2. It uses the existing `pullRequestState` GitHub API method
3. It provides a clear audit trail (`run.conflict_resolved`)
4. It terminates the run gracefully with a meaningful message
5. It doesn't require changes to the sync worker or database logic

---

## Regression Tests to Add

### 1. Test: Retry Stops When Conflict Resolves Mid-Run
**File**: `tests/agent/heal-loop.test.ts` (new test case)

```typescript
it('stops retrying when conflict repair PR no longer has conflicts', async () => {
  const log = journal()
  const recorder = createMemoryRecorder()
  let attempt = 0

  const graph = compileHealGraph({
    git: fakeGit(log, {
      getFailureLogs: async () => {
        attempt += 1
        if (attempt === 1) {
          // First attempt: return conflict error (simulating prepareConflictSnapshot throw)
          throw new Error('The PR no longer has merge conflicts. Refresh repository activity.')
        }
        return 'should not reach here'
      },
    }),
    sandbox: sandboxScript([pass]),
    llm: scriptedLlm(['diff']),
    recorder,
  })

  const finalState = await graph.invoke({
    runId: 'run-conflict-resolved',
    repository: { ...repository, kind: 'conflict' },
    baseSha: 'abc',
    conflictRepair: { prNumber: 7, sourceBranch: 'feature', targetBranch: 'main', sourceSha: 'aaa', targetSha: 'bbb' }
  })

  assert.equal(finalState.status, 'completed')  // or 'failed' with specific message
  assert.match(String(finalState.error), /conflict.*resolved|no longer has merge conflicts/)
  assert.equal(attempt, 1, 'should not retry after conflict resolved')
})
```

### 2. Test: Sync Does Not Retry Resolved Conflict
**File**: `tests/worker/sync.test.ts` (new test case)

```typescript
it('does not retry a conflict repair run when PR no longer conflicts', async () => {
  // Setup: failed conflict run exists in DB
  // Mock github.conflictingPullRequests to return empty for that PR
  // Call retryFailed
  // Verify run is marked succeeded, not re-queued
})
```

### 3. Test: RetrieveNode Re-validates Conflict State
**File**: `tests/agent/nodes.test.ts` (new test case)

```typescript
it('retrieveNode marks run complete when conflict PR is no longer conflicting', async () => {
  // Mock pullRequestState to return mergeable: 'MERGEABLE'
  // Invoke retrieveNode with kind: 'conflict'
  // Verify returned state has status: 'completed'
})
```

---

## Files to Modify (Read-Only Investigation - No Changes Made)

| File | Purpose | Change Type |
|------|---------|-------------|
| `server/agent/nodes.ts` | Add conflict re-validation in `retrieveNode` | **Fix** |
| `server/agent/graph.ts` | Optional: handle conflict-resolved terminal state | **Fix** (if Option B) |
| `tests/agent/heal-loop.test.ts` | Add regression test for retry behavior | **Test** |
| `tests/worker/sync.test.ts` | Add regression test for sync retry logic | **Test** |
| `tests/agent/nodes.test.ts` | Add regression test for retrieveNode | **Test** |

---

## Impact Assessment

- **Low Risk**: Fix is localized to conflict repair runs only (`kind === 'conflict'`)
- **No Effect**: CI/CD/security repair runs unaffected
- **Backward Compatible**: Existing runs with stale data will now terminate gracefully instead of exhausting retries
- **Audit Trail**: New `run.conflict_resolved` audit event provides visibility

---

## Conclusion

The bug stems from **stale conflict detection data** being reused across retries without re-validation. The minimal fix is to add a GitHub API check in `retrieveNode` (or a new pre-diagnose node) that verifies the PR still has `mergeable: CONFLICTING` before attempting repair. If the conflict is resolved, the run should complete gracefully rather than fail and retry.