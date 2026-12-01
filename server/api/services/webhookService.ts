import { databaseUrl } from '../../db/url.ts'
import { createHash, randomUUID } from 'node:crypto'
import { createDb } from '../../db/client.ts'
import { deriveWebhookCorrelationId } from '../../shared/correlation.ts'
import { redactText } from '../../shared/redact.ts'
import { sanitizeUntrustedExternalUrl } from '../../shared/url-safety.ts'
import {
  createMemoryWebhookStore,
  createPostgresWebhookStore,
  type WebhookStore,
} from './webhookStore.ts'

const SAFE_WEBHOOK_SHA = /^[A-Za-z0-9._-]{4,64}$/

function isSafeWebhookSha(sha: string | undefined): sha is string {
  return (
    typeof sha === 'string' &&
    SAFE_WEBHOOK_SHA.test(sha) &&
    !sha.startsWith('-') &&
    !sha.includes('..')
  )
}

function safeHttpsHtmlUrl(value: unknown): string | undefined {
  return sanitizeUntrustedExternalUrl(value)
}

/**
 * Red CI starts a heal. Nothing else does.
 *
 * Order matters: the delivery row is written before the run, so a retried
 * delivery is rejected by the unique index before it can create a second run
 * (docs/backend-architecture.md#auth). A merge only ever confirms a
 * run we already published; it never starts one.
 */
export interface WebhookDependencies {
  readonly store: WebhookStore
}

export interface WebhookResult {
  readonly runId: string | null
}

type RepositoryPayload = {
  id?: number
  name?: string
  full_name?: string
  default_branch?: string
  owner?: { login?: string }
}

type InstallationPayload = {
  id?: number
  account?: { id?: number; login?: string; type?: string }
}

type EventPayload = {
  action?: string
  /** Who triggered the event. On `installation.created`, the person who installed. */
  sender?: { id?: number }
  installation?: InstallationPayload
  repository?: RepositoryPayload
  /** `installation` events list repos here, not on `repository`. */
  repositories?: RepositoryPayload[]
  /**
   * `installation_repositories` lists the change here. `removed` is not
   * applied: dropping a repo from the installation must not delete the row.
   */
  repositories_added?: RepositoryPayload[]
  repositories_removed?: RepositoryPayload[]
  workflow_run?: {
    id?: number
    name?: string
    path?: string
    conclusion?: string
    head_sha?: string
    head_branch?: string | null
    head_repository?: { id?: number } | null
    html_url?: string
    created_at?: string
    run_started_at?: string
  }
  pull_request?: {
    merged?: boolean
    merged_at?: string
    merge_commit_sha?: string | null
    number?: number
    head?: { sha?: string; ref?: string; repo?: { full_name?: string } | null }
  }
}

export class DuplicateDeliveryError extends Error {
  constructor() {
    super('Duplicate delivery')
    this.name = 'DuplicateDeliveryError'
  }
}

/**
 * The heal PR is built on `head_sha` and merged into the default branch, so a
 * failure anywhere else would merge someone else's commits along with the fix:
 * a fork's pull request, a feature branch, or one of our own `adamant/*` PRs
 * (which would also heal itself in a loop). Missing fields fail closed.
 */
function failedOnDefaultBranch(payload: EventPayload): boolean {
  const run = payload.workflow_run
  const repositoryId = payload.repository?.id
  const defaultBranch = payload.repository?.default_branch

  return (
    Boolean(defaultBranch) &&
    run?.head_branch === defaultBranch &&
    repositoryId !== undefined &&
    run?.head_repository?.id === repositoryId
  )
}

function payloadDigest(rawBody: string | undefined, payload: unknown): string {
  const source = rawBody ?? JSON.stringify(payload ?? '')
  return createHash('sha256').update(source).digest('hex')
}

function repositoryIdentity(repository: RepositoryPayload): {
  id: number
  owner: string
  name: string
  defaultBranch: string | null
} | null {
  const owner = repository.owner?.login ?? repository.full_name?.split('/')[0]
  const name = repository.name ?? repository.full_name?.split('/')[1]
  if (!repository.id || !owner || !name) return null
  return {
    id: repository.id,
    owner,
    name,
    // Only a full `repository` object carries it; the lists on `installation`
    // events do not, and a guess must not replace a recorded value.
    defaultBranch: repository.default_branch ?? null,
  }
}

export function createWebhookService(deps: WebhookDependencies) {
  /** Both rows are keyed on GitHub's numeric ids, so this is safe to repeat. */
  async function bind(store: WebhookStore, event: string, payload: EventPayload) {
    const installationId = payload.installation?.id
    if (!installationId) return { installationRowId: null, repositoryRowId: null }

    const accountGithubId = payload.installation?.account?.id
    // On any other event the sender is whoever pushed or opened a PR, not the
    // installer, so only `installation.created` may set it.
    const installedByGithubId =
      event === 'installation' && payload.action === 'created' ? payload.sender?.id : undefined
    const installationRowId = await store.upsertInstallation({
      githubInstallationId: installationId,
      accountLogin: payload.installation?.account?.login ?? 'unknown',
      accountType: payload.installation?.account?.type ?? 'Organization',
      ...(typeof accountGithubId === 'number' ? { accountGithubId } : {}),
      ...(typeof installedByGithubId === 'number' ? { installedByGithubId } : {}),
    })

    const listed = [
      ...(payload.repository ? [payload.repository] : []),
      ...(payload.repositories ?? []),
      // `added` is the only action that names new repos. `removed` stays stored
      // so a later failure on that repo can still heal; this event never starts one.
      ...(payload.action === 'added' ? (payload.repositories_added ?? []) : []),
    ]
    const seen = new Set<number>()
    let primaryRowId: string | null = null
    let onlyRowId: string | null = null
    let count = 0

    for (const repository of listed) {
      const identity = repositoryIdentity(repository)
      if (!identity || seen.has(identity.id)) continue
      seen.add(identity.id)
      const rowId = await store.upsertRepository({
        installationId: installationRowId,
        githubRepoId: identity.id,
        owner: identity.owner,
        name: identity.name,
        defaultBranch: identity.defaultBranch,
      })
      count += 1
      onlyRowId = rowId
      if (payload.repository?.id === identity.id) primaryRowId = rowId
    }

    // An installation-wide event names many repos. Don't pin the delivery to one of them.
    const repositoryRowId = primaryRowId ?? (count === 1 ? onlyRowId : null)
    return { installationRowId, repositoryRowId }
  }

  async function handleWorkflowRun(
    store: WebhookStore,
    deliveryId: string,
    payload: EventPayload,
    repositoryRowId: string | null,
    correlationId?: string,
  ): Promise<string | null> {
    if (payload.action !== 'completed') return null

    const conclusion = payload.workflow_run?.conclusion
    if (
      conclusion !== 'success' &&
      conclusion !== 'failure' &&
      conclusion !== 'cancelled' &&
      conclusion !== 'timed_out'
    ) {
      return null
    }

    const headSha = payload.workflow_run?.head_sha
    if (!repositoryRowId || !isSafeWebhookSha(headSha)) return null
    if (!failedOnDefaultBranch(payload)) return null

    // A merged deploy fix is settled by the next run of the workflow that failed, matched by
    // its file rather than its name, so a deploy found only by its `environment:` settles too.
    const workflowPath = payload.workflow_run?.path
    const workflowName = payload.workflow_run?.name
      ? redactText(payload.workflow_run.name).slice(0, 200)
      : undefined
    const safeHtmlUrl = safeHttpsHtmlUrl(payload.workflow_run?.html_url)
    const startedAt = new Date(
      payload.workflow_run?.run_started_at ?? payload.workflow_run?.created_at ?? Number.NaN,
    )
    const awaitingCdRunId =
      workflowPath && !Number.isNaN(startedAt.getTime())
        ? await store.findAwaitingDeployRun({
            repositoryId: repositoryRowId,
            workflowPath,
            startedAt,
            headSha,
          })
        : null

    if (!awaitingCdRunId && workflowPath && !Number.isNaN(startedAt.getTime())) {
      await store.rememberWorkflowCompletion({
        repositoryId: repositoryRowId,
        workflowPath,
        headSha,
        startedAt,
        conclusion,
        workflowName: workflowName ?? null,
        htmlUrl: safeHtmlUrl ?? null,
      })
    }

    if (awaitingCdRunId) {
      await store.recordAudit(
        awaitingCdRunId,
        conclusion === 'success' ? 'run.deploy_recovered' : 'run.deploy_failed',
        {
          deliveryId,
          headSha,
          startedAt: startedAt.toISOString(),
          conclusion,
          ...(conclusion === 'success' ? {} : { error: 'Deploy workflow failed after PR merged' }),
          ...(workflowName ? { workflowName } : {}),
          ...(workflowPath ? { workflowPath } : {}),
          ...(safeHtmlUrl ? { htmlUrl: safeHtmlUrl } : {}),
        },
      )
      if (conclusion !== 'failure') return awaitingCdRunId
    }

    if (conclusion !== 'failure') return null

    // One heal per commit. Each failing workflow sends its own delivery, and
    // the heal already reads every failed job at this SHA, so a second run
    // would only race the first to a competing PR.
    const runId = randomUUID()
    const created = await store.createQueuedRun({
      runId,
      repositoryId: repositoryRowId,
      sourceSha: headSha,
      idempotencyKey: `workflow_run:${headSha}`,
      ...(correlationId ? { correlationId } : {}),
    })

    if (!created) return awaitingCdRunId

    // The feed carries no repository rows; the name lets `adamant watch` say where.
    await store.recordAudit(created, 'run.queued', {
      deliveryId,
      sourceSha: headSha,
      ...(correlationId ? { correlationId } : {}),
      ...(payload.repository?.full_name ? { repository: payload.repository.full_name } : {}),
    })
    return created
  }

  async function handlePullRequest(
    store: WebhookStore,
    deliveryId: string,
    payload: EventPayload,
    repositoryRowId: string | null,
  ): Promise<null> {
    if (payload.action !== 'closed' || !payload.pull_request?.merged) return null

    const prNumber = payload.pull_request.number
    const headSha = payload.pull_request.head?.sha
    const headRef = payload.pull_request.head?.ref
    const headRepo = payload.pull_request.head?.repo?.full_name
    if (!repositoryRowId || !prNumber) return null

    // A merge confirms a run we opened only when the merged head is the tested
    // commit. It never starts a heal, and it never merges anything a second time.
    const mergeCommitSha = payload.pull_request.merge_commit_sha ?? null
    const mergedAt = payload.pull_request.merged_at ?? null
    const runId = await store.findRunByPullRequest(repositoryRowId, prNumber)
    if (runId && headSha && headRef && headRepo) {
      await store.markRunSucceeded(runId, {
        headSha,
        headRef,
        headRepoFullName: headRepo,
      })
    }
    await store.recordAudit(runId, 'pull_request.merged', {
      deliveryId,
      prNumber,
      ours: runId !== null,
      ...(mergedAt ? { mergedAt } : {}),
      ...(mergeCommitSha ? { mergeCommitSha } : {}),
    })
    if (runId && mergeCommitSha) {
      const workflowPath = await store.workflowPathFor(runId)
      const completion = workflowPath
        ? await store.workflowCompletion(repositoryRowId, workflowPath, mergeCommitSha)
        : null
      const mergedDate = mergedAt ? new Date(mergedAt) : null
      if (
        completion &&
        (mergedDate === null ||
          Number.isNaN(mergedDate.getTime()) ||
          mergedDate < completion.startedAt)
      ) {
        await store.recordAudit(
          runId,
          completion.conclusion === 'success' ? 'run.deploy_recovered' : 'run.deploy_failed',
          {
            deliveryId,
            headSha: completion.headSha,
            startedAt: completion.startedAt.toISOString(),
            conclusion: completion.conclusion,
            ...(completion.conclusion === 'success'
              ? {}
              : { error: 'Deploy workflow failed after PR merged' }),
            ...(completion.workflowName ? { workflowName: completion.workflowName } : {}),
            workflowPath: completion.workflowPath,
            ...(completion.htmlUrl ? { htmlUrl: completion.htmlUrl } : {}),
          },
        )
      }
    }

    return null
  }

  async function dispatch(
    store: WebhookStore,
    deliveryId: string,
    event: string,
    payload: EventPayload,
    repositoryRowId: string | null,
    correlationId?: string,
  ): Promise<string | null> {
    switch (event) {
      case 'workflow_run':
        return handleWorkflowRun(store, deliveryId, payload, repositoryRowId, correlationId)
      case 'pull_request':
        return handlePullRequest(store, deliveryId, payload, repositoryRowId)
      case 'installation':
      case 'installation_repositories':
      case 'ping':
        // The delivery row already stores `event`. Repos were upserted in bind().
        return null
      default:
        return null
    }
  }

  return {
    async processEvent(
      deliveryId: string,
      event: string,
      rawPayload: unknown,
      rawBody?: string,
      correlationHeader?: string | null,
    ): Promise<WebhookResult> {
      return deps.store.transaction(async (store) => {
        const payload = (rawPayload ?? {}) as EventPayload
        const { installationRowId, repositoryRowId } = await bind(store, event, payload)

        const stored = await store.recordDelivery({
          deliveryId,
          eventType: event,
          installationId: installationRowId,
          repositoryId: repositoryRowId,
          payloadDigest: payloadDigest(rawBody, rawPayload),
        })

        if (!stored) {
          throw new DuplicateDeliveryError()
        }

        const correlationId = deriveWebhookCorrelationId(deliveryId, correlationHeader)
        const runId = await dispatch(
          store,
          deliveryId,
          event,
          payload,
          repositoryRowId,
          correlationId,
        )
        await store.markDeliveryProcessed(deliveryId, runId ? 'processed' : 'ignored')

        return { runId }
      })
    },
  }
}

export type WebhookService = ReturnType<typeof createWebhookService>

let cached: WebhookService | null = null

/**
 * Postgres-backed when `NEON_DATABASE_URL` is set, in-memory otherwise, so the API
 * still answers locally without a database. Resolved on first use, not at
 * import, so tests decide which one they get.
 */
export function defaultWebhookService(): WebhookService {
  if (cached) return cached

  const url = databaseUrl()
  cached = url
    ? createWebhookService({
        store: createPostgresWebhookStore(createDb(url)),
      })
    : createWebhookService({
        store: createMemoryWebhookStore(),
      })

  return cached
}

/** Test seam: drops the memoised service so the next call re-reads the env. */
export function resetWebhookService(): void {
  cached = null
}
