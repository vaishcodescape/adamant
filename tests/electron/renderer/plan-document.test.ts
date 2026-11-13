import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  planDocument,
  planFileName,
  revisePlanPrompt,
  splitPlanPrompt,
} from '../../../apps/desktop/src/renderer/lib/agent/plan-document.ts'

describe('plan documents', () => {
  const day = new Date('2026-11-13T10:00:00Z')

  it('names a plan by the day and a short slug of the request', () => {
    assert.equal(
      planFileName('Add rate limits to the API!', day),
      '.adamant/plans/2026-11-13-add-rate-limits-to-the-api.md',
    )
    assert.equal(planFileName('???', day), '.adamant/plans/2026-11-13-plan.md')
    const long = planFileName('one two three four five six seven eight nine ten', day)
    assert.equal(long, '.adamant/plans/2026-11-13-one-two-three-four-five-six-seven-eight.md')
  })

  it('heads the document with the request, quoted', () => {
    assert.equal(
      planDocument('Add rate limits\nper user', '1. Do it\n'),
      '# Add rate limits\n\n> Add rate limits\n> per user\n\n1. Do it\n',
    )
  })

  it('sends the file as it reads now to revise or split', () => {
    const revise = revisePlanPrompt('.adamant/plans/p.md', 'Step 1\nNOTE: use redis')
    assert.match(revise, /Revise the plan saved in \.adamant\/plans\/p\.md/)
    assert.match(revise, /NOTE: use redis/)
    assert.match(splitPlanPrompt('.adamant/plans/p.md', 'Step 1'), /source of truth[\s\S]*Step 1/)
  })
})
