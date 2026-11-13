import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  COMMAND_NAME,
  describeEntry,
  expandSlashCommand,
  MAX_INSTRUCTION_CHARS,
  parseFrontmatter,
  parseSlashInvocation,
  rootsFor,
} from '../../apps/desktop/src/main/slash-command-rules.mts'

// The shape of a SKILL.md as the CLIs install them.
const SKILL = `---
name: add-ipc-method
description: "Add or change a typed method between the renderer and main."
argument-hint: [method name]
---

# Adding an IPC method

Change the contract first.`

describe('slash commands in main', () => {
  it('reads a skill’s frontmatter and keeps its body', () => {
    const parsed = parseFrontmatter(SKILL)
    assert.equal(parsed.fields.name, 'add-ipc-method')
    assert.equal(
      parsed.fields.description,
      'Add or change a typed method between the renderer and main.',
    )
    assert.equal(parsed.fields['argument-hint'], '[method name]')
    assert.match(parsed.body, /^\n# Adding an IPC method/)
    assert.equal(
      describeEntry(parsed),
      'Add or change a typed method between the renderer and main.',
    )
  })

  it('describes a command without frontmatter by its first line', () => {
    const parsed = parseFrontmatter('# Review the diff\r\n\r\nLook for bugs.')
    assert.deepEqual(parsed.fields, {})
    assert.equal(describeEntry(parsed), 'Review the diff')
  })

  it('reads `/name args` only at the start of a prompt, with a name a person could type', () => {
    assert.deepEqual(parseSlashInvocation('/add-ipc-method getUsage please'), {
      name: 'add-ipc-method',
      args: 'getUsage please',
    })
    assert.deepEqual(parseSlashInvocation('  /git:commit  '), { name: 'git:commit', args: '' })
    assert.equal(parseSlashInvocation('please run /review'), null)
    assert.equal(parseSlashInvocation('/../../etc/passwd'), null)
    assert.equal(parseSlashInvocation('/$(rm -rf ~)'), null)
    assert.ok(!COMMAND_NAME.test('-flag'))
  })

  it('writes the skill into the prompt with the request, the same for every provider', () => {
    const prompt = expandSlashCommand(
      { name: 'add-ipc-method', kind: 'skill', source: 'project' },
      parseFrontmatter(SKILL).body,
      'getUsage',
    )
    assert.match(prompt, /Follow the "add-ipc-method" skill from this repository's skills/)
    assert.match(prompt, /<skill>\n# Adding an IPC method/)
    assert.match(prompt, /Request: getUsage$/)
  })

  it('fills $ARGUMENTS in a command, and says what to do when nothing was typed', () => {
    const filled = expandSlashCommand(
      { name: 'fix-issue', kind: 'command', source: 'user' },
      'Fix issue #$ARGUMENTS and add a test.',
      '42',
    )
    assert.match(filled, /Fix issue #42 and add a test\./)
    assert.doesNotMatch(filled, /Request:/)
    const bare = expandSlashCommand(
      { name: 'review', kind: 'command', source: 'user' },
      'Review.',
      '',
    )
    assert.match(bare, /Request: apply the command to this repository/)
  })

  it('bounds a long skill so the composed task keeps the request', () => {
    const prompt = expandSlashCommand(
      { name: 'huge', kind: 'skill', source: 'user' },
      'x'.repeat(MAX_INSTRUCTION_CHARS * 2),
      'go',
    )
    assert.ok(prompt.length < MAX_INSTRUCTION_CHARS + 500)
    assert.match(prompt, /left out for length/)
    assert.match(prompt, /Request: go$/)
  })

  it('looks in each provider’s own folders and the shared .agents ones, project first', () => {
    const claude = rootsFor('claude').map((root) => `${root.source}:${root.dir}`)
    assert.deepEqual(claude.slice(0, 3), [
      'project:.agents/skills',
      'project:.claude/skills',
      'project:.claude/commands',
    ])
    assert.ok(claude.includes('user:skills'))
    assert.ok(!claude.includes('project:.cursor/commands'))
    assert.ok(rootsFor('cursor').some((root) => root.dir === '.cursor/commands'))
    assert.ok(rootsFor('codex').some((root) => root.dir === 'prompts'))
  })
})
