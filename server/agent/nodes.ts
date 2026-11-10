import { createHash } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { type AgentState } from './state.ts'
import {
  type AgentDependencies,
  LlmTruncatedError,
  type PreviousAttempt,
  type Reproduction,
  RunBudgetExceededError,
} from './deps.ts'
import { SecureGitClient, ToolDeniedError } from './tools.ts'
import { parseFailure } from './triage.ts'
import { buildCommitMessage, buildPrBody, buildPrTitle } from './pr.ts'
import { redactText } from './recorder.ts'
import { readSources } from './sources.ts'
import { normalizePatch } from './patch.ts'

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

/** What the user reads on a run that stopped before any repair. */
function notReproducedMessage(seen: Reproduction): string {
  const stopped = 'Adamant changed nothing.'
  switch (seen.status) {
    case 'passed':
      return `The failure did not happen again in the sandbox, so it may be flaky or specific to the CI machine. ${stopped}`
    case 'blocked':
      return `The sandbox cannot check this failure. ${seen.output} ${stopped}`
    case 'install_failed':
      return `The sandbox could not install this project, so it could not look for the failure. ${stopped}`
    case 'missing_command':
      return `A failed CI step needs a command the sandbox does not have. ${stopped}`
    case 'timeout':
      return `The sandbox timed out before it could look for the failure. ${stopped}`
    case 'error':
    case 'reproduced':
      return `The sandbox could not run the failed CI step. ${stopped}`
  }
}

export const createNodes = (deps: AgentDependencies) => {
  const gateway = (state: AgentState) => new SecureGitClient(deps.git, state.runId, deps.recorder)

  /**
   * A fix is only proven against the commit it was tested on. If the default
   * branch has moved, stop and let the new commit's CI start a fresh run if it
   * is still red. Returns the update that ends the run, or null to carry on.
   */
  const stopIfBaseMoved = async (
    state: AgentState,
    stage: string,
  ): Promise<Partial<AgentState> | null> => {
    const status = await gateway(state).baseStatus(state.repository.defaultBranch)
    if (status === 'current') return null
    const branch = state.repository.defaultBranch
    await deps.recorder.audit(status === 'superseded' ? 'run.superseded' : 'run.base_moved', {
      stage,
      baseSha: state.baseSha,
    })
    return {
      status: 'failed',
      error:
        status === 'superseded'
          ? `${branch} has moved on and its CI is green, so this failure no longer needs a fix.`
          : `${branch} moved past the failing commit, so a fix for it would be unproven. A new failure starts a new run.`,
    }
  }

  return {
    retrieveNode: async (state: AgentState): Promise<Partial<AgentState>> => {
      const git = gateway(state)
      const startTime = performance.now()
      // The checkout and the log download wait on different hosts (the
      // repository, then the Actions API), so they overlap. The sources need
      // both: the parsed log names the files, the checkout holds them.
      const [, logs] = await Promise.all([
        git.fetch(state.repository).then(() => git.checkout(state.baseSha)),
        git.getFailureLogs(),
      ])

      // Parsed here, once. Retries reuse it instead of re-downloading the log.
      const failure = parseFailure(logs)
      const sources = await readSources((path) => git.readFile(path), failure)
      const durationMs = Math.max(0, Math.round(performance.now() - startTime))
      await deps.recorder.audit('run.retrieved', {
        stage: 'retrieve',
        baseSha: state.baseSha,
        location: failure.location,
        failingTests: failure.failingTests,
        sources: sources.map((source) => source.path),
        durationMs,
      })

      return { failure, sources, status: 'diagnosing' }
    },

    reproduceNode: async (state: AgentState): Promise<Partial<AgentState>> => {
      // Checked before any spend: a stale failure would only be refused at the PR.
      const stale = await stopIfBaseMoved(state, 'reproduce')
      if (stale) return stale
      if (!deps.sandbox.reproduce) return {}

      const seen = await deps.sandbox.reproduce({ focus: state.failure?.failingTests ?? [] })
      // The commands ran on the checkout the repair is about to read.
      await gateway(state).resetToBase()

      const timing = seen.durationMs === undefined ? {} : { durationMs: seen.durationMs }
      if (seen.status === 'reproduced') {
        await deps.recorder.audit('run.reproduced', {
          stage: 'reproduce',
          commands: seen.commands,
          ...timing,
        })
        return {}
      }

      await deps.recorder.audit('run.not_reproduced', {
        stage: 'reproduce',
        reason: seen.status,
        commands: seen.commands,
        output: seen.output,
        ...timing,
      })
      return { status: 'failed', error: redactText(notReproducedMessage(seen)) }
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

      const attemptNumber = state.attemptNumber + 1
      const startTime = performance.now()
      await deps.recorder.audit('run.patching', {
        stage: 'patch',
        attempt: attemptNumber,
      })

      let reply: string
      let findings: Partial<AgentState> = {}
      try {
        if (deps.repair) {
          const result = await deps.repair.repair({
            failure: state.failure,
            sources: state.sources,
            previousAttempt: previousAttempt(state),
          })
          findings = { diagnostics: result.diagnosis, plan: result.plan }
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
      } catch (error) {
        if (error instanceof RunBudgetExceededError) {
          await deps.recorder.audit('run.budget_exceeded', {
            stage: 'patch',
            attempt: attemptNumber,
            reason: error.message,
          })
          return { attemptNumber, status: 'failed', error: error.message }
        }
        // A reply the model did not finish is a spent attempt with a known
        // cause, not a crashed run; anything else is still one.
        if (!(error instanceof LlmTruncatedError)) throw error
        await deps.recorder.patchAttempt({
          attemptNumber,
          candidateHash: candidateHash(''),
          patchDiff: '',
          outcome: 'generation_error',
          failureReason: error.message,
        })

        return {
          attemptNumber,
          candidatePatch: null,
          candidateHash: null,
          lastAttemptFailure: `${error.message} Write a smaller diff that changes only what the plan needs.`,
          sandboxResult: null,
          status: 'diagnosing',
        }
      }

      const patch = normalizePatch(reply)
      const hash = candidateHash(patch)

      // The same bytes the sandbox already rejected would only fail again, and
      // a sandbox run is the most expensive step there is. Spend the attempt
      // without it and say so, since the feedback evidently did not land.
      if (state.lastAttemptFailure && hash === state.candidateHash) {
        const failureReason = `identical to rejected candidate ${state.attemptNumber}`
        await deps.recorder.patchAttempt({
          attemptNumber,
          candidateHash: hash,
          patchDiff: patch,
          outcome: 'generation_error',
          failureReason,
        })

        return {
          attemptNumber,
          lastAttemptFailure: `${state.lastAttemptFailure}\n\nCandidate ${attemptNumber} repeated this diff byte for byte and was not run.`,
          sandboxResult: null,
          status: 'diagnosing',
        }
      }

      try {
        await gateway(state).applyPatch(patch)
      } catch (error) {
        const failureReason = error instanceof Error ? error.message : String(error)
        await deps.recorder.patchAttempt({
          attemptNumber,
          candidateHash: hash,
          patchDiff: patch,
          outcome: 'generation_error',
          failureReason,
        })

        return {
          attemptNumber,
          candidatePatch: patch,
          candidateHash: hash,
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

      const outcome = await deps.sandbox.runValidation({
        attemptNumber: state.attemptNumber,
        candidateHash: state.candidateHash,
        // The first candidate runs the whole suite. A retry runs the failing
        // tests first; most retries die there, in seconds instead of minutes.
        ...(state.attemptNumber > 1 && state.failure ? { focus: state.failure.failingTests } : {}),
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

      await deps.recorder.patchAttempt({
        attemptNumber: state.attemptNumber,
        candidateHash: state.candidateHash,
        patchDiff: state.candidatePatch,
        outcome: outcome.verdict === 'pass' ? 'success' : 'failed_validation',
        ...(outcome.verdict === 'pass' ? {} : { failureReason: `sandbox ${outcome.verdict}` }),
      })
      // `adamant watch` shows each attempt's verdict; the rows above are not on the feed.
      await deps.recorder.audit('run.sandboxed', {
        stage: 'sandbox',
        attempt: state.attemptNumber,
        verdict: outcome.verdict,
        ...(outcome.durationMs === undefined ? {} : { durationMs: outcome.durationMs }),
      })

      return {
        sandboxResult: {
          verdict: outcome.verdict,
          commands: outcome.commands,
          ...(outcome.exitCode === undefined ? {} : { exitCode: outcome.exitCode }),
        },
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

      const startTime = performance.now()
      await deps.recorder.audit('run.publishing', {
        stage: 'publish',
        attempt: state.attemptNumber,
        candidateHash: state.candidateHash,
      })

      try {
        const stale = await stopIfBaseMoved(state, 'publish')
        if (stale) return stale

        const git = gateway(state)
        const branch = git.agentBranch

        // One push, after the pass. See docs/performance.md.
        await git.commit(buildCommitMessage(state.failure, state.runId))
        const headSha = await git.push(branch)

        const pr = await git.openPr(
          branch,
          state.repository.defaultBranch,
          buildPrTitle(state.failure),
          buildPrBody({
            runId: state.runId,
            failure: state.failure,
            diagnostics: state.diagnostics ?? '',
            plan: state.plan ?? '',
            commands: state.sandboxResult.commands,
            attemptNumber: state.attemptNumber,
            repository: {
              owner: state.repository.owner,
              name: state.repository.name,
              branch: state.repository.defaultBranch,
            },
            baseSha: state.baseSha,
            ...(state.candidatePatch ? { patch: state.candidatePatch } : {}),
          }),
        )

        await deps.recorder.prPublication({
          prNumber: pr.number,
          prUrl: pr.url,
          baseSha: state.baseSha,
          candidateHash: state.candidateHash,
          headSha,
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
        const message = error instanceof Error ? error.message : String(error)
        await deps.recorder.audit('run.publish_failed', { error: message })
        return { error: message, status: 'failed' }
      }
    },

    mergePrNode: async (state: AgentState): Promise<Partial<AgentState>> => {
      if (!state.prNumber) {
        throw new Error('PR number missing before merge phase')
      }

      // Manual mode: the PR is the deliverable and a person merges it. The worker's sync
      // marks the run succeeded once they do, or aborted if they close it.
      if (deps.autoMerge && !(await deps.autoMerge())) {
        await deps.recorder.audit('run.awaiting_review', {
          prNumber: state.prNumber,
          prUrl: state.prUrl,
        })
        return { status: 'awaiting_hitl' }
      }

      try {
        // The PR already exists and may still be wanted, so a person decides.
        const status = await gateway(state).baseStatus(state.repository.defaultBranch)
        if (status !== 'current') {
          await deps.recorder.audit('run.awaiting_review', {
            prNumber: state.prNumber,
            prUrl: state.prUrl,
            reason: status === 'superseded' ? 'superseded' : 'base_moved',
          })
          return { status: 'awaiting_hitl' }
        }

        // The expected number comes from the persisted publication, not from
        // graph state, so passing state to both sides cannot make the gateway's
        // cross-check vacuous.
        const published = await deps.recorder.publishedPrNumber()
        await gateway(state).mergePr(state.prNumber, published)
        await deps.recorder.audit('run.merged', { prNumber: state.prNumber, prUrl: state.prUrl })

        return { status: 'completed' }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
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
