import { z } from 'zod'
import { RunStatusSchema } from './run-status.ts'

// Restated from index.ts, which this module must not import: desktop main bundles only the parts
// of the contract it uses.
const PrNumberSchema = z.number().int().positive()
const PrUrlSchema = z.url({ protocol: /^https$/ })
const TimestampSchema = z.string().datetime({ offset: true })

// ---------------------------------------------------------------------------
// Merge-conflict resolution
// ---------------------------------------------------------------------------

/**
 * A branch name git and GitHub both accept that cannot be read as an option, a range or a
 * reflog entry. Adamant's own `adamant/` heal branches are not taken: a heal never repairs another.
 */
export const BranchNameSchema = z
  .string()
  .min(1)
  .max(255)
  .regex(/^[A-Za-z0-9_][A-Za-z0-9._/-]*$/)
  .refine(
    (name) =>
      !name.includes('..') &&
      !name.includes('//') &&
      !name.endsWith('/') &&
      !name.endsWith('.') &&
      !name.endsWith('.lock') &&
      !name.startsWith('adamant/'),
    { message: 'Not a branch Adamant can resolve' },
  )

/** Resolve one pull request's conflicts, or merge `targetBranch` into `sourceBranch` with no PR. */
export const ResolveConflictRequestSchema = z.union([
  z.object({ prNumber: PrNumberSchema }).strict(),
  z
    .object({ sourceBranch: BranchNameSchema, targetBranch: BranchNameSchema })
    .strict()
    .refine((body) => body.sourceBranch !== body.targetBranch, {
      message: 'The two branches must differ',
    }),
])
export type ResolveConflictRequest = z.infer<typeof ResolveConflictRequestSchema>

/**
 * `requested`: the worker has not read GitHub yet. `queued`: a conflict heal exists (`run`).
 * `refused`: no heal was started; `reason` says why.
 */
export const ConflictResolutionStatusSchema = z.enum(['requested', 'queued', 'refused'])
export type ConflictResolutionStatus = z.infer<typeof ConflictResolutionStatusSchema>

export const ConflictRefusalReasonSchema = z.enum([
  'not_found',
  'not_open',
  'cross_repository',
  'unsupported',
  'no_conflict',
  'checking',
  'healing_off',
  'daily_limit',
  'unavailable',
])
export type ConflictRefusalReason = z.infer<typeof ConflictRefusalReasonSchema>

/** What each refusal says to the person, so every client words it the same way. */
export const CONFLICT_REFUSAL_MESSAGES: Record<ConflictRefusalReason, string> = {
  not_found: 'That pull request or branch was not found on GitHub.',
  not_open: 'That pull request is closed or merged.',
  cross_repository: 'Pull requests from forks are not resolved automatically.',
  unsupported:
    "That pull request is on one of Adamant's own heal branches; resolve the original instead.",
  no_conflict: 'There are no merge conflicts to resolve.',
  checking: 'GitHub is still checking that pull request for conflicts. Try again in a moment.',
  healing_off: 'Healing is turned off for this repository. Turn it on to resolve conflicts.',
  daily_limit: 'This repository has used its heals for today. Try again later.',
  unavailable: 'GitHub could not be reached to read the branches. Try again in a moment.',
}

export const ConflictResolutionSchema = z
  .object({
    id: z.uuid(),
    repositoryId: z.uuid(),
    /** `automatic` when the background sync found the conflicting pull request itself. */
    trigger: z.enum(['manual', 'automatic']),
    status: ConflictResolutionStatusSchema,
    /** Null for two branches with no pull request between them. */
    prNumber: PrNumberSchema.nullable(),
    /** The branch the resolution lands on (a PR's head); null until GitHub was read for a PR. */
    sourceBranch: z.string().nullable(),
    /** The branch merged into it (a PR's base). */
    targetBranch: z.string().nullable(),
    sourceSha: z.string().nullable(),
    targetSha: z.string().nullable(),
    reason: ConflictRefusalReasonSchema.nullable(),
    /** `CONFLICT_REFUSAL_MESSAGES[reason]`, ready to show; null unless refused. */
    message: z.string().nullable(),
    /** The conflict heal, once queued: follow it with GET /runs/:id like any other heal. */
    run: z
      .object({
        id: z.uuid(),
        status: RunStatusSchema,
        /** The fix pull request into `sourceBranch`, once opened. */
        prNumber: PrNumberSchema.nullable(),
        prUrl: PrUrlSchema.nullable(),
      })
      .strict()
      .nullable(),
    requestedAt: TimestampSchema,
    updatedAt: TimestampSchema,
  })
  .strict()
export type ConflictResolution = z.infer<typeof ConflictResolutionSchema>

export const ConflictResolutionListSchema = z
  .object({ conflicts: z.array(ConflictResolutionSchema).max(100) })
  .strict()

/** Whether the sync resolves conflicting pull requests on its own; manual requests work either way. */
export const ConflictSettingsSchema = z.object({ autoResolve: z.boolean() }).strict()
export type ConflictSettings = z.infer<typeof ConflictSettingsSchema>

export const ConflictSettingsStatusSchema = ConflictSettingsSchema.extend({
  /** Whether this user may change it (the installation's owner or installer). */
  canManage: z.boolean(),
}).strict()
export type ConflictSettingsStatus = z.infer<typeof ConflictSettingsStatusSchema>
