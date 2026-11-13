import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { type CliEvent } from '../../server/agent/providers/cli-events.ts'
import { createCliEventReader } from '../../server/agent/providers/registry.ts'

const CWD = '/work/checkout'
const SECRET = 'ghp_abcdefghijklmnopqrstuv'

const read = (provider: 'claude' | 'codex' | 'cursor', lines: readonly unknown[]): CliEvent[] => {
  const reader = createCliEventReader(provider, CWD)
  return lines.flatMap((line) => reader(typeof line === 'string' ? line : JSON.stringify(line)))
}

describe('CLI event streams', () => {
  // Shapes as Claude Code 2.1 prints them with --output-format stream-json --verbose.
  it('reads Claude Code tool calls with their results, its todo list and its session', () => {
    const session = '023cfa8f-901b-4e02-b405-1377db9027ed'
    const events = read('claude', [
      { type: 'system', subtype: 'init', cwd: CWD, session_id: session, tools: ['Bash'] },
      {
        type: 'assistant',
        session_id: session,
        message: {
          content: [
            {
              type: 'tool_use',
              id: 'toolu_1',
              name: 'TodoWrite',
              input: {
                todos: [
                  { content: 'Read sum.ts', status: 'in_progress', activeForm: 'Reading' },
                  { content: 'Fix it', status: 'pending', activeForm: 'Fixing' },
                ],
              },
            },
            {
              type: 'tool_use',
              id: 'toolu_2',
              name: 'Edit',
              input: { file_path: `${CWD}/src/sum.ts` },
            },
          ],
        },
      },
      {
        type: 'user',
        session_id: session,
        message: {
          content: [
            { type: 'tool_result', tool_use_id: 'toolu_1', content: 'ok' },
            { type: 'tool_result', tool_use_id: 'toolu_2', content: 'ok' },
          ],
        },
      },
      {
        type: 'assistant',
        session_id: session,
        message: {
          content: [
            {
              type: 'tool_use',
              id: 'toolu_3',
              name: 'Bash',
              input: { command: `GITHUB_TOKEN=${SECRET} npm test`, description: 'Run tests' },
            },
          ],
        },
      },
      {
        type: 'user',
        session_id: session,
        message: {
          content: [
            { type: 'tool_result', tool_use_id: 'toolu_3', is_error: true, content: 'Exit code 1' },
          ],
        },
      },
      'not json at all',
      { type: 'result', subtype: 'success', is_error: false, result: 'done', session_id: session },
    ])
    assert.deepEqual(events.slice(0, 2), [
      { kind: 'session', id: session },
      {
        kind: 'plan',
        todos: [
          { content: 'Read sum.ts', status: 'in_progress' },
          { content: 'Fix it', status: 'pending' },
        ],
      },
    ])
    assert.deepEqual(events[2], { kind: 'step', name: 'edit_file', detail: 'src/sum.ts', ok: true })
    const shell = events[3]
    assert.equal(shell?.kind, 'step')
    assert.ok(shell?.kind === 'step' && shell.name === 'shell' && !shell.ok)
    assert.ok(shell?.kind === 'step' && !String(shell.detail).includes(SECRET))
    assert.equal(
      events.length,
      4,
      'the todo call is a plan, not a step, and the session repeats once',
    )
  })

  // Shapes as codex-cli 0.167 prints them with `exec --json`.
  it('reads Codex items and unwraps its shell wrapper', () => {
    const events = read('codex', [
      { type: 'thread.started', thread_id: '01a1d113-9089-7f52-8e6d-1354efe98816' },
      { type: 'turn.started' },
      {
        type: 'item.started',
        item: {
          id: 'item_1',
          type: 'command_execution',
          command: "/bin/zsh -lc 'npm test'",
          exit_code: null,
        },
      },
      {
        type: 'item.completed',
        item: {
          id: 'item_1',
          type: 'command_execution',
          command: "/bin/zsh -lc 'npm test'",
          aggregated_output: 'ok',
          exit_code: 0,
          status: 'completed',
        },
      },
      {
        type: 'item.completed',
        item: {
          id: 'item_2',
          type: 'file_change',
          status: 'completed',
          changes: [
            { path: `${CWD}/src/sum.ts`, kind: 'update' },
            { path: `${CWD}/src/new.ts`, kind: 'add' },
          ],
        },
      },
      {
        type: 'item.updated',
        item: {
          id: 'item_3',
          type: 'todo_list',
          items: [
            { text: 'Find the cause', completed: true },
            { text: 'Fix it', completed: false },
          ],
        },
      },
      { type: 'item.completed', item: { id: 'item_4', type: 'agent_message', text: 'done' } },
      { type: 'turn.completed', usage: { input_tokens: 1 } },
    ])
    assert.deepEqual(events, [
      { kind: 'session', id: '01a1d113-9089-7f52-8e6d-1354efe98816' },
      { kind: 'step', name: 'shell', detail: 'npm test', ok: true },
      { kind: 'step', name: 'edit_file', detail: 'src/sum.ts', ok: true },
      { kind: 'step', name: 'write_file', detail: 'src/new.ts', ok: true },
      {
        kind: 'plan',
        todos: [
          { content: 'Find the cause', status: 'completed' },
          { content: 'Fix it', status: 'pending' },
        ],
      },
    ])
  })

  // Cursor's documented stream-json shapes; this machine's Cursor CLI was signed out.
  it('reads Cursor tool calls when they complete, with failures marked', () => {
    const session = 'c6b62c6f-7ead-4fd6-9922-e952131177ff'
    const events = read('cursor', [
      { type: 'system', subtype: 'init', session_id: session, cwd: CWD },
      {
        type: 'tool_call',
        subtype: 'started',
        call_id: 'a',
        session_id: session,
        tool_call: {
          updateTodosToolCall: { args: { todos: [{ content: 'Fix', status: 'pending' }] } },
        },
      },
      {
        type: 'tool_call',
        subtype: 'started',
        call_id: 'b',
        session_id: session,
        tool_call: { shellToolCall: { args: { command: 'pnpm test' } } },
      },
      {
        type: 'tool_call',
        subtype: 'completed',
        call_id: 'b',
        session_id: session,
        tool_call: {
          shellToolCall: { args: { command: 'pnpm test' }, result: { failure: { exitCode: 1 } } },
        },
      },
      {
        type: 'tool_call',
        subtype: 'completed',
        call_id: 'c',
        session_id: session,
        tool_call: {
          readToolCall: { args: { path: `${CWD}/a.ts` }, result: { success: { content: 'x' } } },
        },
      },
      { type: 'result', subtype: 'success', is_error: false, result: 'done', session_id: session },
    ])
    assert.deepEqual(events, [
      { kind: 'session', id: session },
      { kind: 'plan', todos: [{ content: 'Fix', status: 'pending' }] },
      { kind: 'step', name: 'shell', detail: 'pnpm test', ok: false },
      { kind: 'step', name: 'read_file', detail: 'a.ts', ok: true },
    ])
  })

  it('shows paths from the checkout however the CLI spells its folder', () => {
    const reader = createCliEventReader('codex', '/var/folders/x/checkout')
    const events = [
      `/private/var/folders/x/checkout/src/a.ts`,
      `/var/folders/x/checkout/src/b.ts`,
    ].flatMap((file) =>
      reader(
        JSON.stringify({
          type: 'item.completed',
          item: {
            type: 'file_change',
            status: 'completed',
            changes: [{ path: file, kind: 'update' }],
          },
        }),
      ),
    )
    assert.deepEqual(
      events.map((event) => (event.kind === 'step' ? event.detail : null)),
      ['src/a.ts', 'src/b.ts'],
    )
  })
})
