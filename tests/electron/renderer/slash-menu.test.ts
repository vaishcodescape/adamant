import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { installBrowserStubs } from '../../helpers/renderer-env.ts'

installBrowserStubs()
const SRC = '../../../apps/desktop/src/renderer'
const {
  applySlashItem,
  attachedCommand,
  commandInPrompt,
  rankSlashItems,
  slashMenuItems,
  slashQuery,
  withCommand,
} = await import(`${SRC}/lib/composer/slash-commands.ts`)

describe('slash commands in the composer', () => {
  const catalog = [
    {
      name: 'review',
      description: 'Review the change',
      argumentHint: null,
      kind: 'command' as const,
      source: 'project' as const,
    },
    {
      name: 'add-ipc-method',
      description: 'Add a typed IPC method',
      argumentHint: '[name]',
      kind: 'skill' as const,
      source: 'project' as const,
    },
    // Shadowed by Adamant's own /plan.
    {
      name: 'plan',
      description: 'x',
      argumentHint: null,
      kind: 'skill' as const,
      source: 'user' as const,
    },
  ]

  it('opens only for a / that starts the message, up to the caret', () => {
    assert.equal(slashQuery('/re', 3), 're')
    assert.equal(slashQuery('/', 1), '')
    assert.equal(slashQuery('/review now', 11), null)
    assert.equal(slashQuery('fix /re', 7), null)
    assert.equal(slashQuery('/a/b', 4), null)
  })

  it('lists Adamant’s commands first and hides a skill that shares a name with one', () => {
    const items = slashMenuItems(catalog)
    assert.deepEqual(
      items.map((item: { origin: string; name: string }) => `${item.origin}:${item.name}`),
      [
        'local:plan',
        'local:debug',
        'local:split',
        'local:agent',
        'catalog:add-ipc-method',
        'catalog:review',
      ],
    )
  })

  it('ranks literal name hits first', () => {
    const ranked = rankSlashItems(slashMenuItems(catalog), 're')
    assert.equal(ranked[0]?.name, 'review')
  })

  it('inserts a picked skill and keeps what was typed after it; a local command leaves the text', () => {
    const items = slashMenuItems(catalog)
    const review = items.find((item: { origin: string; name: string }) => item.name === 'review')
    const plan = items.find((item: { origin: string; name: string }) => item.name === 'plan')
    assert.ok(review !== undefined && plan !== undefined)
    assert.deepEqual(applySlashItem('/rev the auth change', 4, review), {
      value: '/review the auth change',
      caret: 8,
    })
    assert.deepEqual(applySlashItem('/pl', 3, plan), { value: '', caret: 0 })
  })
})

describe('a picked skill as a chip', () => {
  const catalog = [
    {
      name: 'write-tests',
      description: 'Add focused unit tests',
      argumentHint: '[file]',
      kind: 'skill' as const,
      source: 'project' as const,
    },
  ]

  it('becomes a chip once its name is finished, and only for a known name', () => {
    assert.equal(attachedCommand('/write-tests', catalog), null, 'still typing: the menu shows')
    assert.deepEqual(attachedCommand('/write-tests ', catalog), { command: catalog[0], rest: '' })
    assert.deepEqual(attachedCommand('/Write-Tests sum.ts please', catalog), {
      command: catalog[0],
      rest: 'sum.ts please',
    })
    assert.equal(attachedCommand('/review this', catalog), null)
    assert.equal(attachedCommand('write-tests now', catalog), null)
  })

  it('keeps the draft as `/name request`, so sending is unchanged', () => {
    assert.equal(withCommand(catalog[0], 'sum.ts'), '/write-tests sum.ts')
    const parsed = attachedCommand(withCommand(catalog[0], 'line one\nline two'), catalog)
    assert.equal(parsed?.rest, 'line one\nline two')
  })

  it('reads a sent prompt, which was trimmed and may be the name alone', () => {
    assert.deepEqual(commandInPrompt('/write-tests', catalog), { command: catalog[0], rest: '' })
    assert.deepEqual(commandInPrompt('  /write-tests   sum.ts  ', catalog), {
      command: catalog[0],
      rest: 'sum.ts',
    })
    assert.equal(commandInPrompt('/unknown thing', catalog), null)
  })
})
