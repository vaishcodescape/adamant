/** Where saved plans live in a repository; committed or ignored as the team chooses. */
export const PLANS_DIRECTORY = '.adamant/plans'

/** A plan's file name: the day it was saved and a slug of what was asked, e.g. `2026-11-13-add-rate-limits.md`. */
export function planFileName(request: string, savedAt: Date): string {
  const day = savedAt.toISOString().slice(0, 10)
  const slug = request
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .split('-')
    .slice(0, 8)
    .join('-')
    .slice(0, 60)
    .replace(/-+$/, '')
  return `${PLANS_DIRECTORY}/${day}-${slug || 'plan'}.md`
}

/** The saved document: the request it answers, then the plan as the agent wrote it. */
export function planDocument(request: string, plan: string): string {
  const title = request.split('\n', 1)[0]?.trim().slice(0, 120) || 'Plan'
  const asked = request
    .trim()
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n')
  return `# ${title}\n\n${asked}\n\n${plan.trim()}\n`
}

/** Asks plan mode to rework the saved plan as it now reads, edits and notes included. */
export function revisePlanPrompt(path: string, text: string): string {
  return [
    `Revise the plan saved in ${path}. Its current text is below; the user may have edited it or left notes in it — follow those.`,
    'Re-check anything the notes question against the code, and answer with the complete revised plan, not a list of changes.',
    '```markdown',
    text.trim(),
    '```',
  ].join('\n\n')
}

/** Asks multi-task mode to split the saved plan into tasks that can run in parallel. */
export function splitPlanPrompt(path: string, text: string): string {
  return [
    `Split the plan saved in ${path} into tasks. Its current text is below and is the source of truth: do what it says, no more.`,
    '```markdown',
    text.trim(),
    '```',
  ].join('\n\n')
}
