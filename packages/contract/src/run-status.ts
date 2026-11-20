import { z } from 'zod'

/** Its own module so a part of the contract that needs it does not import the whole index. */
export const RunStatusSchema = z.enum([
  'queued',
  'running',
  'report_only',
  'awaiting_hitl',
  'changes_requested',
  'publishing',
  'succeeded',
  'aborted',
  'failed',
])

export type RunStatus = z.infer<typeof RunStatusSchema>
