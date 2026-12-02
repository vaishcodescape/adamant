import { z } from 'zod'
import { HEAL_PROVIDERS, PROVIDER_DEFINITIONS } from './providers.ts'

export const HealEffortSchema = z.enum(['low', 'medium', 'high', 'xhigh'])
export const HealModelIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/)

/**
 * The coding agents a heal can run on. Each runs through whichever credential the worker's machine
 * has for it: a model API key in the worker's own agent loop, or else the agent's CLI and the
 * login it is signed in with. Cursor has only the CLI.
 */
export const HealProviderSchema = z.enum(HEAL_PROVIDERS)
export type HealProvider = z.infer<typeof HealProviderSchema>

/** One provider, model and effort. An absent model is the provider's own default. */
export const HealModelChoiceSchema = z
  .object({
    provider: HealProviderSchema,
    model: HealModelIdSchema.optional(),
    effort: HealEffortSchema.optional(),
  })
  .strict()
export type HealModelChoice = z.infer<typeof HealModelChoiceSchema>

/**
 * What a heal does when its provider reports a usage or rate limit. `fallback` moves on to the
 * next choice in `fallbacks` that is not limited itself, and waits only once every choice is;
 * `wait` keeps to the provider it started on and resumes there when the limit resets. Either way
 * the heal is queued again for the reset rather than failed, and the attempt is not spent.
 */
export const HealLimitPolicySchema = z.enum(['fallback', 'wait'])
export type HealLimitPolicy = z.infer<typeof HealLimitPolicySchema>

export const MAX_HEAL_FALLBACKS = 3

/**
 * Persisted with the queued job, so retries use the choice made when the heal started. An absent
 * provider is the first provider the worker can run. Settings saved before fallbacks existed have
 * none, which `fallback` treats as waiting for the reset.
 */
export const HealModelSettingsSchema = z
  .object({
    provider: HealProviderSchema.optional(),
    model: HealModelIdSchema.optional(),
    effort: HealEffortSchema.optional(),
    fallbacks: z.array(HealModelChoiceSchema).max(MAX_HEAL_FALLBACKS).optional(),
    onLimit: HealLimitPolicySchema.optional(),
  })
  .strict()

export type HealModelSettings = z.infer<typeof HealModelSettingsSchema>
export type HealEffort = z.infer<typeof HealEffortSchema>

/**
 * A model id a heal may ask that provider for. Family names (`opus`, `auto`) have no version, and
 * a model from another provider (a GPT id on Claude) is not one of its models.
 */
export function healModelFor(
  provider: HealProvider,
  model: string | undefined,
): string | undefined {
  if (model === undefined || !/\d/.test(model)) return undefined
  if (provider === 'claude') return model.startsWith('claude-') ? model : undefined
  if (provider === 'codex') return /^(?:gpt|o\d|codex)/.test(model) ? model : undefined
  return model
}

function usableChoice(choice: HealModelChoice): HealModelChoice {
  const model = healModelFor(choice.provider, choice.model)
  if (model === undefined) {
    if (choice.model === undefined) return choice
    return {
      provider: choice.provider,
      ...(choice.effort === undefined ? {} : { effort: choice.effort }),
    }
  }
  return choice.model === model ? choice : { ...choice, model }
}

/**
 * The choices a heal may run on, in the order it tries them: the chosen provider, then each
 * fallback that names a different provider and model. `available` picks the provider when none
 * was chosen; with nothing available the first known provider stands, so the run says why it
 * cannot start instead of silently doing nothing.
 */
export function healChoices(
  settings: HealModelSettings,
  available: (provider: HealProvider) => boolean = () => true,
): HealModelChoice[] {
  const provider =
    settings.provider ?? HEAL_PROVIDERS.find((candidate) => available(candidate)) ?? 'codex'
  const primary: HealModelChoice = usableChoice({
    provider,
    ...(settings.model === undefined ? {} : { model: settings.model }),
    ...(settings.effort === undefined ? {} : { effort: settings.effort }),
  })
  const seen = new Set<string>()
  const choices: HealModelChoice[] = []
  for (const choice of [primary, ...(settings.fallbacks ?? []).map(usableChoice)]) {
    const key = `${choice.provider}:${choice.model ?? ''}`
    if (seen.has(key)) continue
    seen.add(key)
    choices.push(choice)
  }
  return choices
}

/**
 * Claude Code, Codex, and Cursor are the providers a worker heal runs on. The choice that was
 * saved stays first; either of the other two is added so a CLI that is not installed here is
 * skipped and the next one runs. OpenRouter stays out unless the heal named it.
 */
export function withCliProviders(choices: readonly HealModelChoice[]): HealModelChoice[] {
  const present = new Set(choices.map((choice) => choice.provider))
  const added = HEAL_PROVIDERS.filter(
    (provider) => provider !== 'openrouter' && !present.has(provider),
  )
  return [...choices, ...added.map((provider) => ({ provider }))]
}

export const HealModelOptionSchema = z.object({
  id: HealModelIdSchema,
  label: z.string().min(1).max(200),
  efforts: z.array(HealEffortSchema).max(4),
})
export type HealModelOption = z.infer<typeof HealModelOptionSchema>

/**
 * How the worker reaches a provider: `api` is a model API key in its own agent loop, `cli` is the
 * provider's CLI running headless on the login it is signed in with.
 */
export const HealTransportSchema = z.enum(['api', 'cli'])
export type HealTransport = z.infer<typeof HealTransportSchema>

export const ProviderUnavailableReasonSchema = z.enum([
  'not_installed',
  'signed_out',
  'subscription_expired',
  'worker_unconfigured',
  'invalid_key',
  'rate_limited',
])
export type ProviderUnavailableReason = z.infer<typeof ProviderUnavailableReasonSchema>

/**
 * One provider's models, how the worker would run it, and why it cannot when it cannot. `limited`
 * is the reset time of a usage limit the worker last hit on it, while that limit holds.
 */
export const HealProviderCatalogSchema = z.object({
  provider: HealProviderSchema,
  available: z.boolean(),
  transport: HealTransportSchema.optional(),
  /** One line, safe to show: the credential it runs on, e.g. "Claude Code login". */
  via: z.string().max(120).optional(),
  reason: z.string().max(300).optional(),
  reasonCode: ProviderUnavailableReasonSchema.optional(),
  limitedUntil: z.iso.datetime().optional(),
  models: z.array(HealModelOptionSchema).max(100),
})
export type HealProviderCatalog = z.infer<typeof HealProviderCatalogSchema>
export const HealModelCatalogSchema = z.array(HealProviderCatalogSchema).max(4)

/** Maps structured unavailability reasons to clear user-facing guidance. */
export function describeUnavailableReason(
  catalog:
    { reason?: string | undefined; reasonCode?: ProviderUnavailableReason | undefined } | undefined,
  provider: HealProvider,
): string {
  if (!catalog) return 'Not available'
  if (catalog.reasonCode) {
    const label = PROVIDER_DEFINITIONS[provider]?.shortLabel ?? provider
    switch (catalog.reasonCode) {
      case 'signed_out':
        return `Sign in with the ${label} CLI`
      case 'subscription_expired':
        return 'Subscription expired'
      case 'not_installed':
        // The worker's reason names the binary and how to install it; keep that guidance.
        return catalog.reason ?? 'CLI not installed'
      case 'worker_unconfigured':
        return 'Worker has no provider configured'
      case 'invalid_key':
        return 'Invalid API key'
      case 'rate_limited':
        return 'Rate limited'
    }
  }
  return catalog.reason ?? 'Not available'
}

/** How many heals a repository may start in any rolling 24 hours, unless its owner changes it. */
export const DEFAULT_MAX_HEALS_PER_DAY = 3
export const MAX_HEALS_PER_DAY_LIMIT = 20
export const HEAL_WINDOW_MS = 24 * 60 * 60 * 1000

export const RepositoryHealSettingsSchema = z
  .object({
    automatic: z.boolean(),
    modelSettings: HealModelSettingsSchema,
    maxHealsPerDay: z.number().int().min(1).max(MAX_HEALS_PER_DAY_LIMIT),
  })
  .strict()
export type RepositoryHealSettings = z.infer<typeof RepositoryHealSettingsSchema>

/** What a repository with no saved settings gets: healing on, so a red check starts a heal. */
export const DEFAULT_REPOSITORY_HEAL_SETTINGS: RepositoryHealSettings = {
  automatic: true,
  modelSettings: {},
  maxHealsPerDay: DEFAULT_MAX_HEALS_PER_DAY,
}

/** A repository's settings with how much of its daily limit the last 24 hours used. */
export const RepositoryHealStatusSchema = RepositoryHealSettingsSchema.extend({
  repositoryId: z.uuid(),
  healsLast24h: z.number().int().nonnegative(),
  /** When the next heal may start, while the limit is reached; null otherwise. */
  nextHealAt: z.iso.datetime().nullable(),
  /** Whether this user may change the settings (the installation's owner or installer). */
  canManage: z.boolean(),
}).strict()
export type RepositoryHealStatus = z.infer<typeof RepositoryHealStatusSchema>
export const RepositoryHealStatusListSchema = z.array(RepositoryHealStatusSchema).max(1000)

export type HealAllowance =
  | { readonly allowed: true; readonly used: number; readonly nextHealAt: null }
  | {
      readonly allowed: false
      readonly reason: 'stopped' | 'daily-limit'
      readonly used: number
      readonly nextHealAt: Date | null
    }

/**
 * Whether a repository may start another heal now, from the start times of its recent runs.
 * The window rolls, so the next heal is possible 24 hours after the oldest run still counted.
 * The run gate and the API both use this, so the app never shows a limit the worker ignores.
 */
export function healAllowance(
  settings: Pick<RepositoryHealSettings, 'automatic' | 'maxHealsPerDay'>,
  recentRunTimes: ReadonlyArray<Date>,
  now: Date,
): HealAllowance {
  const since = now.getTime() - HEAL_WINDOW_MS
  const counted = recentRunTimes
    .map((time) => time.getTime())
    .filter((time) => time > since)
    .sort((a, b) => a - b)
  const used = counted.length
  if (used >= settings.maxHealsPerDay) {
    // The oldest runs leave the window first; enough of them must leave to free one slot.
    const freeing = counted[used - settings.maxHealsPerDay]
    const nextHealAt = freeing === undefined ? null : new Date(freeing + HEAL_WINDOW_MS)
    if (!settings.automatic) return { allowed: false, reason: 'stopped', used, nextHealAt }
    return { allowed: false, reason: 'daily-limit', used, nextHealAt }
  }
  if (!settings.automatic) return { allowed: false, reason: 'stopped', used, nextHealAt: null }
  return { allowed: true, used, nextHealAt: null }
}

export const ConflictRepairSchema = z
  .object({
    /** Absent when two branches are merged with no pull request between them. */
    prNumber: z.number().int().positive().optional(),
    sourceBranch: z.string().min(1).max(255),
    sourceSha: z.string().regex(/^[a-f0-9]{40}$/i),
    targetBranch: z.string().min(1).max(255),
    targetSha: z.string().regex(/^[a-f0-9]{40}$/i),
  })
  .strict()
export type ConflictRepair = z.infer<typeof ConflictRepairSchema>

/** npm package names and versions reach shell commands and regexes, so only their own alphabets pass. */
const NpmPackageNameSchema = z
  .string()
  .max(214)
  .regex(/^(?:@[a-z0-9~][a-z0-9._~-]*\/)?[a-z0-9~][a-z0-9._~-]*$/)
const PackageVersionSchema = z
  .string()
  .max(128)
  .regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/)

export const VulnerabilityRepairSchema = z
  .object({
    findingId: z.string().min(1),
    packageName: NpmPackageNameSchema,
    installedVersion: PackageVersionSchema,
    fixedVersion: PackageVersionSchema,
    advisoryId: z.string().min(1),
    cveAliases: z.array(z.string()).default([]),
    severity: z.enum(['critical', 'high', 'moderate', 'low']),
    targetBranch: z.string().min(1).max(255),
    targetSha: z.string().regex(/^[a-f0-9]{40}$/i),
  })
  .strict()
export type VulnerabilityRepair = z.infer<typeof VulnerabilityRepairSchema>

export const SecurityFindingStatusSchema = z.enum([
  'open',
  'fixing',
  'fixed',
  'ignored',
  'scanner_error',
  'reproduced',
])
export type SecurityFindingStatus = z.infer<typeof SecurityFindingStatusSchema>

export const SecurityFindingSeveritySchema = z.enum(['critical', 'high', 'moderate', 'low'])
export type SecurityFindingSeverity = z.infer<typeof SecurityFindingSeveritySchema>

export const SecurityFindingSchema = z
  .object({
    id: z.string().min(1),
    repositoryId: z.string().min(1),
    packageName: z.string().min(1),
    installedVersion: z.string().min(1),
    advisoryId: z.string().min(1),
    cveAliases: z.array(z.string()).default([]),
    severity: SecurityFindingSeveritySchema,
    fixedVersion: z.string().nullable(),
    summary: z.string(),
    status: SecurityFindingStatusSchema,
    runId: z.string().nullable(),
    scannedSha: z.string(),
    firstSeenAt: z.string().datetime({ offset: true }),
    lastSeenAt: z.string().datetime({ offset: true }),
    createdAt: z.string().datetime({ offset: true }),
    updatedAt: z.string().datetime({ offset: true }),
    // M3-2: Code vulnerability fields (absent for OSV findings)
    cweId: z.string().optional(),
    reproduced: z.boolean().optional(),
    oracleStatus: z.enum(['pending', 'passed', 'failed', 'inconclusive']).nullable().optional(),
  })
  .strict()
export type SecurityFinding = z.infer<typeof SecurityFindingSchema>

export const RepositoryVulnerabilitiesResponseSchema = z
  .object({
    findings: z.array(SecurityFindingSchema),
  })
  .strict()
export type RepositoryVulnerabilitiesResponse = z.infer<
  typeof RepositoryVulnerabilitiesResponseSchema
>

export const FixVulnerabilityResponseSchema = z
  .object({
    runId: z.string(),
    status: z.literal('queued'),
  })
  .strict()
export type FixVulnerabilityResponse = z.infer<typeof FixVulnerabilityResponseSchema>
