/** The run an activity message names, when it names one. Hosted and local events both put it on `data`. */
export function activityRunId(data: Record<string, unknown>): string | null {
  const runId = data.runId
  return typeof runId === 'string' && runId.length > 0 ? runId : null
}
