import { createHash } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { type AgentState } from './state.ts'
import {
  type AgentDependencies,
  LlmTruncatedError,
  type PreviousAttempt,
  type PullRequestRef,
} from './deps.ts'
import { SecureGitClient, ToolDeniedError } from './tools.ts'
import { parseFailure, type FailureContext } from './triage.ts'
import { buildCommitMessage, buildPrBody, buildPrTitle } from './pr.ts'
import {
  baseInstallFailedReason,
  COULD_NOT_REPRODUCE_REASON,
  finalRunReason,
  isTransientInfrastructureError,
  publicToolText,
  RunStoppedError,
  unfixableFailureReason,
} from './public-errors.ts'
import { NO_CANDIDATE_HASH, redactText, type TriageRecord } from './recorder.ts'
import { resolveFaultInjector } from '../shared/fault-injection.ts'
import { exactTestCounts } from '../shared/test-counts.ts'
import { sandboxResumeDelay, SandboxUnavailableError } from './sandbox-unavailable.ts'
import { readSources } from './sources.ts'
import { normalizePatch } from './patch.ts'
import {
  isRepeatedDiffNotice,
  sandboxFailureReason,
  withoutRepeatNotices,
} from './repeated-diff.ts'

const candidateHash = (patch: string) => createHash('sha256').update(patch).digest('hex')

/**
 * What the last candidate got wrong, handed to the next diagnose. Without it a
 * retry re-sends the identical prompt and gets the identical patch, so this is
 * what makes the loop converge instead of repeating itself.
 */
function previousAttempt(state: AgentState): PreviousAttempt | null {
  if (state.attemptNumber < 1 || !state.lastAttemptFailure) {
    return null
  }

  // Empty when the reply never became a diff (cut off); the failure says so.
  return {
    attemptNumber: state.attemptNumber,
    patch: state.candidatePatch ?? '',
    failure: state.lastAttemptFailure,
  }
}

export const createNodes = (deps: AgentDependencies) => {
  const faults = resolveFaultInjector(deps.faultInjector)
  const gateway = (state: AgentState) =>
    new SecureGitClient(deps.git, state.runId, deps.recorder, {
      kind: state.kind,
      dependencyRepair: state.dependencyRepair,
    })
  // The run's triage_results row, which the run detail and review packet read and nothing wrote,
  // so every run said no triage was recorded. A write that fails never changes what the heal
  // does next: one exit is inside a catch that would otherwise carry on into a repair.
  const recordTriage = async (
    failure: FailureContext,
    category: TriageRecord['category'],
    reasonCode: string,
  ): Promise<void> => {
    const at = failure.location ? /^(.*):(\d+)$/.exec(failure.location) : null
    await deps.recorder
      .triage?.({
        parsedError: failure.firstError,
        filePath: at?.[1] ?? failure.location,
        lineNumber: at?.[2] ? Number(at[2]) : null,
        failingTests: failure.failingTests,
        category,
        reasonCode,
      })
      .catch(() => {})
  }

  return {
    retrieveNode: async (state: AgentState): Promise<Partial<AgentState>> => {
      // Budget already spent, including a resume that only repeated a rejected diff.
      if (state.attemptNumber > 0 && state.attemptNumber >= state.maxAttempts) return {}
      await faults.check('repair.retrieve.before', { runId: state.runId })
      const git = gateway(state)
      const startTime = performance.now()
      let kind = state.kind ?? 'ci'

      if (kind === 'conflict') {
        if (!deps.git.conflictStillActive) {
          const error = 'Conflict run initialized without conflictStillActive support'
          await deps.recorder.audit('run.conflict_check_failed', {
            stage: 'retrieve',
            baseSha: state.baseSha,
            error,
          })
          return { status: 'failed', error }
        }
        try {
          const stillActive = await git.conflictStillActive()
          if (!stillActive) {
            const error = 'Conflict was resolved externally; no repair needed.'
            await deps.recorder.audit('run.conflict_resolved', {
              stage: 'retrieve',
              baseSha: state.baseSha,
            })
            return { status: 'completed', error }
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          await deps.recorder.audit('run.conflict_check_failed', {
            stage: 'retrieve',
            baseSha: state.baseSha,
            error: message,
          })
          return { status: 'failed', error: message }
        }
      }

      // The checkout and the log download wait on different hosts (the
      // repository, then the Actions API), so they overlap. The sources need
      // both: the parsed log names the files, the checkout holds them.
      const [, logs] = await Promise.all([
        git.fetch(state.repository).then(() => git.checkout(state.baseSha)),
        git.getFailureLogs(),
      ])

      // No failed job at this commit (a re-run went green, or the checks that failed are not
      // Actions runs). The sandbox could not reproduce anything, so any patch would pass
      // untested: end the run before a model is asked to invent a fix.
      if (logs.trim() === '') {
        const error =
          'No failed check was found at this commit, so there is nothing to fix. It may have passed on a re-run.'
        await deps.recorder.audit('run.no_failure', { stage: 'retrieve', baseSha: state.baseSha })
        return { status: 'failed', error }
      }

      // The image the sandbox will actually run, pulled while the checks and sources are read.
      const imageReady = (deps.sandbox.unavailable?.() ?? Promise.resolve(null)).catch(
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
      )
      const failure = parseFailure(logs)
      const sourcesReady = readSources((file) => git.readFile(file), failure).then(
        (value) => ({ ok: true as const, value }),
        (error: unknown) => ({ ok: false as const, error }),
      )

      let deployEnvironment = state.deployEnvironment ?? null
      let deployWorkflow = state.deployWorkflow ?? null
      if (deps.sandbox.failedChecks && kind !== 'security') {
        // A failed read of the checks says nothing about the run. A lost lease or a refused
        // kind update must stop the heal instead of letting a secrets-only deploy continue.
        let checks: Awaited<ReturnType<NonNullable<typeof deps.sandbox.failedChecks>>> | null
        try {
          checks = (await deps.sandbox.failedChecks()) ?? null
        } catch {
          checks = null
        }
        if (checks?.isDeploy || checks?.environment) {
          if (kind !== 'conflict') {
            kind = 'cd'
            deployEnvironment = checks.environment ?? null
            deployWorkflow = checks.deployWorkflow ?? null
            if (deps.setRunKind) await deps.setRunKind('cd')
          }
        }
        if (
          checks &&
          checks.commands.length === 0 &&
          checks.blocked.length > 0 &&
          !checks.installFailed &&
          !checks.unreadable
        ) {
          const error = unfixableFailureReason(checks.blocked[0])
          await deps.recorder.audit('run.unfixable_failure', {
            stage: 'retrieve',
            baseSha: state.baseSha,
            blocked: checks.blocked,
            reason: error,
            ...(deployEnvironment ? { environment: deployEnvironment } : {}),
            ...(deployWorkflow
              ? { workflowPath: deployWorkflow.path, workflowName: deployWorkflow.name }
              : {}),
          })
          await recordTriage(failure, 'report_only', 'failed_step_not_rerunnable')
          void imageReady
          void sourcesReady
          return { status: 'failed', error, kind, deployEnvironment, deployWorkflow }
        }
      }

      const loaded = await sourcesReady
      if (!loaded.ok) throw loaded.error
      const sources = loaded.value
      // Before any model is paid: a candidate the sandbox cannot test would only be thrown away.
      const unavailable = await imageReady
      if (unavailable) {
        throw new SandboxUnavailableError(
          unavailable,
          new Date(Date.now() + sandboxResumeDelay(unavailable)),
        )
      }

      let reproduction: string | null = state.reproduction ?? null
      let uninstallable: string | null = null
      if (!reproduction && deps.sandbox.reproduce && kind !== 'security') {
        await faults.check('validation.repro.before', { runId: state.runId })
        try {
          const outcome = await deps.sandbox.reproduce(failure.failingTests)
          if (outcome?.baseInstallFailed) uninstallable = outcome.output
          if (outcome?.verdict === 'pass') {
            await deps.recorder.audit('run.not_reproduced', {
              stage: 'retrieve',
              baseSha: state.baseSha,
            })
            await recordTriage(failure, 'report_only', 'not_reproduced')
            return { status: 'failed', error: COULD_NOT_REPRODUCE_REASON }
          }
          if (outcome?.verdict === 'fail') {
            reproduction = redactText(outcome.output).slice(-8_000)
          }
        } catch {
          // If reproduction cannot run, carry on as today
        }
      }
      // Before any model is paid, like the image above: every candidate would meet the same
      // install, and a repair attempt spent on it tells the model its diff was at fault.
      if (uninstallable !== null) {
        const reason = baseInstallFailedReason(publicToolText(redactText(uninstallable)))
        throw new SandboxUnavailableError(
          reason,
          new Date(Date.now() + sandboxResumeDelay(`${reason}\n${uninstallable}`)),
        )
      }

      const durationMs = Math.max(0, Math.round(performance.now() - startTime))
      await recordTriage(failure, 'repairable', reproduction ? 'reproduced' : 'log_only')
      await deps.recorder.audit('run.retrieved', {
        stage: 'retrieve',
        baseSha: state.baseSha,
        location: failure.location,
        failingTests: failure.failingTests,
        sources: sources.map((source) => source.path),
        kind,
        ...(deployEnvironment ? { environment: deployEnvironment } : {}),
        // Read back by the webhook: the next run of this workflow says whether the fix deployed.
        ...(deployWorkflow
          ? { workflowPath: deployWorkflow.path, workflowName: deployWorkflow.name }
          : {}),
        durationMs,
      })

      return {
        failure,
        sources,
        reproduction,
        kind,
        deployEnvironment,
        deployWorkflow,
        status: 'diagnosing',
      }
    },

    diagnoseNode: async (state: AgentState): Promise<Partial<AgentState>> => {
      if (!state.failure || !deps.llm) {
        throw new Error('Failure context missing before diagnose phase')
      }

      const attempt = state.attemptNumber
      const startTime = performance.now()
      await deps.recorder.audit('run.diagnosing', {
        stage: 'diagnose',
        attempt,
      })

      const diagnostics = await deps.llm.diagnose({
        failure: state.failure,
        sources: state.sources,
        previousAttempt: previousAttempt(state),
      })

      const durationMs = Math.max(0, Math.round(performance.now() - startTime))
      await deps.recorder.audit('run.diagnosed', {
        stage: 'diagnose',
        attempt,
        durationMs,
      })

      return { diagnostics, status: 'planning' }
    },

    planNode: async (state: AgentState): Promise<Partial<AgentState>> => {
      if (!state.failure || !state.diagnostics || !deps.llm) {
        throw new Error('Diagnostics missing before planning phase')
      }

      const attempt = state.attemptNumber
      const startTime = performance.now()
      await deps.recorder.audit('run.planning', {
        stage: 'plan',
        attempt,
      })

      const plan = await deps.llm.plan({
        failure: state.failure,
        sources: state.sources,
        diagnostics: state.diagnostics,
      })

      const durationMs = Math.max(0, Math.round(performance.now() - startTime))
      await deps.recorder.audit('run.planned', {
        stage: 'plan',
        attempt,
        durationMs,
      })

      return { plan, status: 'patching' }
    },

    /**
     * Writes the candidate into the worktree. A diff that does not apply is an
     * attempt that failed, not a crashed run: it is recorded and fed back so
     * the next pass can correct it.
     */
    patchNode: async (state: AgentState): Promise<Partial<AgentState>> => {
      if (!state.failure || (!deps.repair && (!state.diagnostics || !state.plan))) {
        throw new Error('Plan missing before patching phase')
      }
      // The previous attempt already resubmitted a rejected diff. Another repair copies it.
      if (state.untestedCandidate == null && isRepeatedDiffNotice(state.lastAttemptFailure)) {
        return {
          attemptNumber: state.maxAttempts,
          sandboxResult: null,
          status: 'diagnosing',
        }
      }

      const attemptNumber = state.attemptNumber + 1
      const startTime = performance.now()
      await deps.recorder.audit('run.patching', {
        stage: 'patch',
        attempt: attemptNumber,
      })

      let reply: string
      // Cleared by every outcome below: the untested candidate is tested once, then repairs resume.
      let findings: Partial<AgentState> = { untestedCandidate: null }
      const untested = state.untestedCandidate
      try {
        await faults.check('repair.generate.before', {
          runId: state.runId,
          attempt: attemptNumber,
        })
        if (untested) {
          await deps.recorder.audit('run.candidate_resumed', { attempt: attemptNumber })
          // No repair runs to start the install, so it starts here, while the checkout is still
          // the unchanged code: a failure is then the sandbox's, not this candidate's. The
          // validation below reuses it unless the candidate changes a manifest.
          await deps.sandbox.prepare?.()
          findings = {
            untestedCandidate: null,
            diagnostics: untested.diagnosis,
            plan: untested.plan,
          }
          reply = untested.patch
        } else if (deps.repair) {
          const result = await deps.repair.repair({
            failure: state.failure,
            sources: state.sources,
            previousAttempt: previousAttempt(state),
            reproduction: state.reproduction,
            kind: state.kind,
          })
          findings = { ...findings, diagnostics: result.diagnosis, plan: result.plan }
          reply = result.patch
        } else {
          reply = await deps.llm.patch({
            failure: state.failure,
            sources: state.sources,
            diagnostics: state.diagnostics ?? '',
            plan: state.plan ?? '',
            previousAttempt: previousAttempt(state),
          })
        }
        await faults.check('repair.generate.after', {
          runId: state.runId,
          attempt: attemptNumber,
        })
      } catch (error) {
        // A reply the model did not finish or a candidate refused during repair is a
        // spent attempt with a known cause, not a crashed run; anything else is still one.
        if (!(error instanceof LlmTruncatedError) && !(error instanceof ToolDeniedError)) {
          throw error
        }
        await deps.recorder.patchAttempt({
          attemptNumber,
          candidateHash: NO_CANDIDATE_HASH,
          patchDiff: '',
          outcome: 'generation_error',
          failureReason: error.message,
        })

        return {
          attemptNumber,
          candidatePatch: null,
          candidateHash: null,
          lastAttemptFailure:
            error instanceof ToolDeniedError
              ? error.message
              : `${error.message} Write a smaller diff that changes only what the plan needs.`,
          sandboxResult: null,
          status: 'diagnosing',
        }
      }

      const patch = normalizePatch(reply)
      const hash = candidateHash(patch)

      // The same bytes the sandbox already rejected would only fail again, and
      // a sandbox run is the most expensive step there is. Spend the attempt
      // without it and say so, since the feedback evidently did not land.
      // Check full candidate history to detect replays across retries and restarts.
      const isDuplicate =
        (state.candidateHashes && state.candidateHashes.includes(hash)) ||
        (state.lastAttemptFailure && hash === state.candidateHash)

      if (isDuplicate) {
        const failureReason = `identical to rejected candidate ${state.attemptNumber}`
        await deps.recorder.patchAttempt({
          attemptNumber,
          candidateHash: hash,
          patchDiff: patch,
          outcome: 'generation_error',
          failureReason,
        })

        const kept = withoutRepeatNotices(state.lastAttemptFailure)
        return {
          untestedCandidate: null,
          attemptNumber,
          candidateHashes: [hash],
          // Keep the sandbox result that rejected this diff, and say once that a repeat was
          // not run. Stacking that sentence is what made the next attempt submit it again.
          lastAttemptFailure: [
            kept,
            `Candidate ${attemptNumber} repeated this diff byte for byte and was not run. Submit a different repair.`,
          ]
            .filter((part) => part.length > 0)
            .join('\n\n'),
          sandboxResult: null,
          status: 'diagnosing',
        }
      }

      try {
        await faults.check('repair.patch.apply', { runId: state.runId, attempt: attemptNumber })
        await gateway(state).applyPatch(patch)
      } catch (error) {
        const failureReason = error instanceof Error ? error.message : String(error)
        await deps.recorder.patchAttempt({
          attemptNumber,
          candidateHash: hash,
          patchDiff: patch,
          outcome: 'generation_error',
          // The model reads git's own words below; the timeline gets them without worker paths.
          failureReason: publicToolText(failureReason),
        })

        return {
          untestedCandidate: null,
          attemptNumber,
          candidatePatch: patch,
          candidateHash: hash,
          candidateHashes: [hash],
          // A refusal already says what was wrong; "did not apply" would send the
          // next attempt after line numbers instead.
          lastAttemptFailure:
            error instanceof ToolDeniedError
              ? failureReason
              : `The diff did not apply: ${failureReason}`,
          sandboxResult: null,
          status: 'diagnosing',
        }
      }

      const durationMs = Math.max(0, Math.round(performance.now() - startTime))
      await deps.recorder.audit('run.patched', {
        stage: 'patch',
        attempt: attemptNumber,
        candidateHash: hash,
        durationMs,
      })

      return {
        ...findings,
        attemptNumber,
        candidatePatch: patch,
        candidateHash: hash,
        candidateHashes: [hash],
        lastAttemptFailure: null,
        status: 'sandboxing',
      }
    },

    sandboxNode: async (state: AgentState): Promise<Partial<AgentState>> => {
      if (!state.candidatePatch || !state.candidateHash) {
        throw new Error('Candidate patch missing before sandbox phase')
      }

      await deps.recorder.audit('run.sandboxing', {
        stage: 'sandbox',
        attempt: state.attemptNumber,
        candidateHash: state.candidateHash,
      })

      const validation = {
        attemptNumber: state.attemptNumber,
        candidateHash: state.candidateHash,
        // The tests named in the log run first on every attempt. A miss ends
        // there, in seconds. Only a pass continues to the full suite, and only
        // that full run can say pass, so the merge gate is unchanged.
        ...(state.failure && state.failure.failingTests.length > 0
          ? { focus: state.failure.failingTests }
          : {}),
      }
      await faults.check('validation.sandbox.before', {
        runId: state.runId,
        attempt: state.attemptNumber,
      })
      let outcome = await deps.sandbox.runValidation(validation)

      // `docker run` does not start the daemon. A dead engine is an infra error here, so start
      // Docker and run this same check once more before the heal is parked.
      let why: string | null | undefined
      if (
        outcome.verdict === 'error' &&
        /docker daemon|connect to the docker/i.test(outcome.output)
      ) {
        why = await deps.sandbox.unavailable?.()
        if (why == null && deps.sandbox.unavailable) {
          outcome = await deps.sandbox.runValidation(validation)
        }
      }

      // The sandbox itself could not run. Another patch could not be tested either, so the heal
      // waits and carries on later instead of spending attempts and tokens. The candidate goes
      // with it, so the resumed heal tests this one instead of paying for another.
      if (outcome.verdict === 'error') {
        const reason =
          why ??
          (outcome.baseInstallFailed
            ? baseInstallFailedReason(publicToolText(redactText(outcome.output)))
            : 'The sandbox could not run, so no fix could be tested. It will try again once Docker is up.')
        throw new SandboxUnavailableError(
          reason,
          new Date(Date.now() + sandboxResumeDelay(`${reason}\n${outcome.output}`)),
          {
            attemptNumber: state.attemptNumber,
            patch: state.candidatePatch,
            diagnosis: state.diagnostics,
            plan: state.plan,
          },
        )
      }

      await faults.check('validation.sandbox.after', {
        runId: state.runId,
        attempt: state.attemptNumber,
      })
      // The merge gate reads this row back, so it is written before any push.
      await deps.recorder.sandboxResult({
        attemptNumber: state.attemptNumber,
        candidateHash: state.candidateHash,
        baseSha: state.baseSha,
        commands: outcome.commands,
        verdict: outcome.verdict,
        ...(outcome.exitCode === undefined ? {} : { exitCode: outcome.exitCode }),
        ...(outcome.durationMs === undefined ? {} : { durationMs: outcome.durationMs }),
      })

      await faults.check('validation.sandbox.persist', {
        runId: state.runId,
        attempt: state.attemptNumber,
      })
      await deps.recorder.patchAttempt({
        attemptNumber: state.attemptNumber,
        candidateHash: state.candidateHash,
        patchDiff: state.candidatePatch,
        outcome: outcome.verdict === 'pass' ? 'success' : 'failed_validation',
        ...(outcome.verdict === 'pass'
          ? {}
          : { failureReason: sandboxFailureReason(outcome.verdict, outcome.output) }),
      })
      // `adamant watch` shows each attempt's verdict; the rows above are not on the feed.
      // The output is not stored anywhere, so the test counts the run's validation summary
      // reports are read from it here; without them every validation read as partial.
      const counts = exactTestCounts(outcome.output)
      await deps.recorder.audit('run.sandboxed', {
        stage: 'sandbox',
        attempt: state.attemptNumber,
        verdict: outcome.verdict,
        ...(outcome.durationMs === undefined ? {} : { durationMs: outcome.durationMs }),
        ...(counts ?? {}),
      })

      return {
        sandboxResult: {
          verdict: outcome.verdict,
          commands: outcome.commands,
          ...(outcome.exitCode === undefined ? {} : { exitCode: outcome.exitCode }),
        },
        unverifiedCandidate: outcome.unverifiedSecurity ?? false,
        securityOracleStatus: outcome.oracleStatus ?? null,
        lastAttemptFailure:
          outcome.verdict === 'pass'
            ? null
            : `Candidate ${state.attemptNumber} still fails (${outcome.verdict}):\n${redactText(outcome.output)}`,
      }
    },

    openPrNode: async (state: AgentState): Promise<Partial<AgentState>> => {
      if (state.sandboxResult?.verdict !== 'pass') {
        throw new Error('Cannot open PR without a passing sandbox result.')
      }
      if (!state.failure || !state.candidateHash) {
        throw new Error('Candidate missing before publish phase')
      }
      const failure = state.failure
      const sandboxResult = state.sandboxResult
      const candidateHash = state.candidateHash

      const startTime = performance.now()
      await deps.recorder.audit('run.publishing', {
        stage: 'publish',
        attempt: state.attemptNumber,
        candidateHash,
      })

      try {
        const git = gateway(state)
        const branch = git.agentBranch
        const buildBody = () =>
          buildPrBody({
            runId: state.runId,
            failure,
            diagnostics: state.diagnostics ?? '',
            plan: state.plan ?? '',
            commands: sandboxResult.commands,
            attemptNumber: state.attemptNumber,
            repository: {
              owner: state.repository.owner,
              name: state.repository.name,
              branch: state.repository.defaultBranch,
            },
            baseSha: state.baseSha,
            kind: state.kind,
            environment: state.deployEnvironment,
            workflowName: state.deployWorkflow?.name ?? null,
            unverifiedCandidate: state.unverifiedCandidate,
            ...(state.candidatePatch ? { patch: state.candidatePatch } : {}),
          })

        const failClosedReview = async (
          prRef: PullRequestRef,
          reason: string,
          errorMessage: string,
        ): Promise<Partial<AgentState>> => {
          await deps.recorder.audit('run.awaiting_review', {
            prNumber: prRef.number,
            prUrl: prRef.url,
            reason,
          })
          return {
            prNumber: prRef.number,
            prUrl: prRef.url,
            status: 'awaiting_hitl',
            error: errorMessage,
          }
        }

        const dispatchPullRequestOutcome = async (
          prRef: PullRequestRef,
          phase: 'preflight' | 'post_open',
          pushedHeadSha?: string,
          prBody?: string,
        ): Promise<Partial<AgentState> | null> => {
          if (prRef.merged) {
            if (prRef.mergeVerified === true) {
              const resolvedHeadSha =
                prRef.headSha ?? pushedHeadSha ?? (await deps.recorder.publishedHeadSha?.())
              if (resolvedHeadSha) {
                await deps.recorder.prPublication({
                  prNumber: prRef.number,
                  prUrl: prRef.url,
                  baseSha: state.baseSha,
                  candidateHash,
                  headSha: resolvedHeadSha,
                  ...(prBody ? { body: prBody } : {}),
                })
              }
              await deps.recorder.audit('run.merged', {
                prNumber: prRef.number,
                prUrl: prRef.url,
                ...(resolvedHeadSha ? { headSha: resolvedHeadSha } : {}),
                reconciled: true,
              })
              return { prNumber: prRef.number, prUrl: prRef.url, status: 'completed' }
            }
            const reason = prRef.outcomeReason ?? 'merged_commit_unverified'
            return failClosedReview(
              prRef,
              reason,
              'Pull request is marked merged, but merge verification could not confirm candidate equivalence; human review required.',
            )
          }

          if (prRef.closedByMaintainer) {
            return failClosedReview(
              prRef,
              'pr_closed_by_maintainer',
              'Pull request was closed by a human maintainer; automated modification halted.',
            )
          }
          if (prRef.outcomeReason === 'pr_closed_unverified') {
            return failClosedReview(
              prRef,
              'pr_closed_unverified',
              'Pull request closure provenance could not be verified; automated modification halted.',
            )
          }
          if (prRef.outcomeReason === 'closed_pr_head_diverged') {
            return failClosedReview(
              prRef,
              'closed_pr_head_diverged',
              'Closed pull request head commit diverges from candidate; automated modification halted.',
            )
          }
          if (prRef.outcomeReason && !prRef.created && !prRef.reopened) {
            return failClosedReview(
              prRef,
              prRef.outcomeReason,
              `Pull request reconciliation halted (${prRef.outcomeReason}); human review required.`,
            )
          }
          if (
            prRef.state === 'closed' &&
            !prRef.created &&
            !prRef.reopened &&
            (phase === 'post_open' || prRef.closedByMaintainer !== false)
          ) {
            return failClosedReview(
              prRef,
              phase === 'post_open' ? 'pr_not_open' : 'pr_closed_unverified',
              phase === 'post_open'
                ? 'Pull request is not open for automated merging; human review required.'
                : 'Pull request closure provenance could not be verified; automated modification halted.',
            )
          }
          return null
        }

        // Pre-flight lookup: fail transparently on API/network errors (do NOT convert to null)
        // and halt safely without committing/pushing on merged, human-closed, unverified, or diverged PRs.
        await faults.check('github.pr.find', {
          runId: state.runId,
          attempt: state.attemptNumber,
        })
        const existingPr = await git.findPr(branch)
        if (existingPr) {
          const preflightOutcome = await dispatchPullRequestOutcome(existingPr, 'preflight')
          if (preflightOutcome) return preflightOutcome
          // The run's own branch already has an open pull request: an earlier attempt opened
          // it and died before recording it. This attempt's candidate is a different commit,
          // and the bot may replace its own branch, so pushing would change what the open pull
          // request shows after it was opened, under its reviewer, to a commit no publication
          // records (a merge then refuses it). The pull request already holds a candidate the
          // sandbox passed. A conflict repair is different: it is meant to push onto the open
          // pull request it repairs, and one the bot closed is reopened below.
          if (state.kind !== 'conflict' && existingPr.state === 'open') {
            return failClosedReview(
              existingPr,
              'recovered_existing_pr',
              'An earlier attempt of this heal already opened this pull request; review it there.',
            )
          }
        }

        // One push, after the pass. See docs/performance.md.
        await faults.check('git.commit.before', {
          runId: state.runId,
          attempt: state.attemptNumber,
        })
        await git.commit(buildCommitMessage(state.failure, state.runId, state.kind))
        await faults.check('git.push.before', {
          runId: state.runId,
          attempt: state.attemptNumber,
        })
        const headSha = await git.push(branch)
        await faults.check('git.push.after', {
          runId: state.runId,
          attempt: state.attemptNumber,
        })

        const body = buildBody()
        await faults.check('github.pr.open', {
          runId: state.runId,
          attempt: state.attemptNumber,
        })
        const pr = await git.openPr(
          branch,
          state.repository.defaultBranch,
          buildPrTitle(state.failure, state.kind),
          body,
        )

        const postOpenOutcome = await dispatchPullRequestOutcome(pr, 'post_open', headSha, body)
        if (postOpenOutcome) return postOpenOutcome

        await deps.recorder.prPublication({
          prNumber: pr.number,
          prUrl: pr.url,
          baseSha: state.baseSha,
          candidateHash: state.candidateHash,
          headSha,
          body,
        })
        const durationMs = Math.max(0, Math.round(performance.now() - startTime))
        await deps.recorder.audit('run.pr_opened', {
          stage: 'publish',
          attempt: state.attemptNumber,
          prNumber: pr.number,
          prUrl: pr.url,
          headSha,
          durationMs,
        })

        return { prNumber: pr.number, prUrl: pr.url, status: 'publishing' }
      } catch (error) {
        // Stopped runs, fencing errors, and transient infrastructure failures must propagate
        // to graphStep so lease release, retry backoff, and fencing invariants stay intact.
        if (error instanceof RunStoppedError) throw error
        if (
          error instanceof Error &&
          (error.name === 'FencedWorkerError' || error.name === 'MissingWorkerLeaseError')
        ) {
          throw error
        }
        if (isTransientInfrastructureError(error)) throw error
        console.error('[heal] opening the pull request failed:', error)
        const message = finalRunReason(error)
        await deps.recorder.audit('run.publish_failed', { error: message })
        return { error: message, status: 'failed' }
      }
    },

    mergePrNode: async (state: AgentState): Promise<Partial<AgentState>> => {
      if (!state.prNumber) {
        throw new Error('PR number missing before merge phase')
      }

      // Manual mode, CD run, or security run: CD and security runs never merge on their own,
      // whatever the repo's merge setting. The PR is the deliverable and a person merges it.
      if (
        state.kind === 'cd' ||
        state.kind === 'security' ||
        (deps.autoMerge && !(await deps.autoMerge()))
      ) {
        await deps.recorder.audit('run.awaiting_review', {
          prNumber: state.prNumber,
          prUrl: state.prUrl,
          ...(state.kind === 'cd' ? { reason: 'cd_deploy_review' } : {}),
          ...(state.kind === 'security'
            ? {
                reason: state.unverifiedCandidate
                  ? 'unverified_security_candidate'
                  : 'security_vulnerability_review',
              }
            : {}),
        })
        return { status: 'awaiting_hitl' }
      }

      // The sandbox passed this patch on `baseSha`. If the branch has moved since, merging by
      // itself would land a combination nothing tested, so a person decides instead. A read
      // that fails is not "the branch is where we left it". Conflict repairs are based on the
      // pull request's own branch, so they do not take this check.
      if (state.kind !== 'conflict' && deps.git.baseBranchHead) {
        let head: string | null
        try {
          head = await deps.git.baseBranchHead()
        } catch {
          head = null
        }
        if (head !== state.baseSha) {
          await deps.recorder.audit('run.awaiting_review', {
            prNumber: state.prNumber,
            prUrl: state.prUrl,
            reason: head === null ? 'base_unreadable' : 'base_moved',
          })
          return { status: 'awaiting_hitl' }
        }
      }

      try {
        // The expected number comes from the persisted publication, not from
        // graph state, so passing state to both sides cannot make the gateway's
        // cross-check vacuous.
        const published = await deps.recorder.publishedPrNumber()
        await faults.check('github.pr.merge', {
          runId: state.runId,
          attempt: state.attemptNumber,
        })
        await gateway(state).mergePr(state.prNumber, published)
        await deps.recorder.audit('run.merged', { prNumber: state.prNumber, prUrl: state.prUrl })

        return { status: 'completed' }
      } catch (error) {
        if (error instanceof RunStoppedError) throw error
        // A timeout can land after GitHub has already merged. Settle only when the
        // merged head is the commit the sandbox passed.
        const again = await deps.git.pullRequestHead?.(state.prNumber).catch(() => null)
        const tested = await deps.recorder.publishedHeadSha()
        const expectedRepo = `${state.repository.owner}/${state.repository.name}`.toLowerCase()
        if (
          again?.merged &&
          tested &&
          again.headSha.toLowerCase() === tested.toLowerCase() &&
          again.headRef === `adamant/${state.runId}` &&
          again.headRepoFullName === expectedRepo
        ) {
          await deps.recorder.audit('run.merged', {
            prNumber: state.prNumber,
            prUrl: state.prUrl,
            headSha: tested,
            reconciled: true,
          })
          return { status: 'completed' }
        }
        console.error('[heal] merging the pull request failed:', error)
        const message = finalRunReason(error)
        await deps.recorder.audit('run.merge_failed', { prNumber: state.prNumber, error: message })

        return { error: message, status: 'failed' }
      }
    },

    giveUpNode: async (state: AgentState): Promise<Partial<AgentState>> => {
      const error = `Repair stopped after ${state.attemptNumber} attempt(s) without a passing sandbox.`
      await deps.recorder.audit('run.gave_up', {
        attempts: state.attemptNumber,
        lastFailure: state.lastAttemptFailure,
      })

      return { status: 'failed', error }
    },
  }
}
