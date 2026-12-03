import { createInterface } from 'node:readline'
import { z } from 'zod'

const Request = z.object({
  id: z.union([z.number(), z.string()]).optional(),
  method: z.string().optional(),
  params: z.record(z.string(), z.unknown()).optional(),
  result: z.unknown().optional(),
  error: z.unknown().optional(),
})
const mode = process.env.ADAMANT_CODEX_FIXTURE_MODE ?? 'normal'
const send = (value: unknown) => process.stdout.write(`${JSON.stringify(value)}\n`)
let turn = 0
let pendingApproval: string | undefined
let pendingTurnRequest: number | string | undefined
const completed = (status = 'completed') =>
  send({
    method: 'turn/completed',
    params: { threadId: 'native-session', turn: { id: `turn-${turn}`, status } },
  })

createInterface({ input: process.stdin }).on('line', (line) => {
  const request = Request.parse(JSON.parse(line))
  const { id, method, params } = request
  if (!method) {
    if (id === pendingApproval) {
      send({
        method: 'item/agentMessage/delta',
        params: {
          threadId: 'native-session',
          turnId: `turn-${turn}`,
          itemId: 'answer',
          delta: JSON.stringify(request.result ?? request.error),
        },
      })
      completed()
    }
    return
  }
  if (method === 'initialize') send({ id, result: { userAgent: 'scripted-codex' } })
  else if (method === 'thread/start' || method === 'thread/resume') {
    send({
      id,
      result: {
        thread: { id: mode === 'wrong-session' ? 'unexpected-session' : 'native-session' },
        cwd: mode === 'wrong-cwd' ? '/unexpected' : params?.cwd,
      },
    })
  } else if (method === 'turn/start') {
    turn++
    if (mode === 'malformed') {
      process.stdout.write('not json\n')
      return
    }
    if (mode === 'oversized') {
      process.stdout.write('x'.repeat(1024 * 1024 + 1))
      return
    }
    if (mode === 'timeout') return
    if (mode === 'rpc-error') {
      send({ id, error: { code: -1, message: 'Native turn rejected' } })
      return
    }
    if (mode === 'early-completion') {
      send({
        method: 'turn/started',
        params: { threadId: 'native-session', turn: { id: `turn-${turn}`, status: 'inProgress' } },
      })
      completed()
      send({ id, result: { turn: { id: `turn-${turn}` } } })
      return
    }
    if (mode === 'cancel-startup') pendingTurnRequest = id
    else send({ id, result: { turn: { id: `turn-${turn}` } } })
    send({
      method: 'turn/started',
      params: { threadId: 'native-session', turn: { id: `turn-${turn}`, status: 'inProgress' } },
    })
    if (mode === 'hold' || mode === 'cancel-startup') return
    if (mode === 'flood') {
      for (let i = 0; i < 300; i++)
        send({ method: 'fixture/notification', params: { threadId: 'native-session' } })
      return
    }
    if (mode.startsWith('github-')) {
      const sha = 'a'.repeat(40)
      const repository_full_name = 'owner/cart'
      const tree = {
        path: 'src/cart.js',
        type: 'blob',
        mode: '100644',
        content: 'file contents do not belong in the prompt',
      }
      const operations: Record<string, [string, Record<string, unknown>]> = {
        'github-create-tree': [
          'github.create_tree',
          {
            repository_full_name: undefined,
            owner: 'owner',
            repo: 'cart',
            base_tree_sha: sha,
            tree_elements: [tree, { ...tree, path: '.github/workflows/ci.yml' }],
          },
        ],
        'github-create-commit': [
          'github.create_commit',
          {
            repository_full_name: undefined,
            repository: 'owner/cart',
            parent_sha: sha,
            tree_sha: sha,
          },
        ],
        'github-update-ref': ['github.update_ref', { branch_name: 'main', sha, force: false }],
        'github-force-ref': ['github.update_ref', { branch_name: 'main', sha, force: true }],
        'github-merge-commit': [
          'github.create_commit',
          { parent_sha: sha, tree_sha: sha, additional_parent_shas: ['b'.repeat(40)] },
        ],
        'github-replace-tree': ['github.create_tree', { tree_elements: [tree] }],
        'github-delete-entry': [
          'github.create_tree',
          { base_tree_sha: sha, tree_elements: [{ ...tree, content: undefined, sha: null }] },
        ],
        'github-conflicting-destination': [
          'github.update_ref',
          { repository: 'other/cart', branch_name: 'main', sha },
        ],
        'github-other-tool': ['github.merge_pull_request', {}],
      }
      const [tool_name, args] = operations[mode] ?? [
        'github.update_file',
        { branch: 'main', path: tree.path, content: tree.content },
      ]
      pendingApproval = 'github-1'
      send({
        id: pendingApproval,
        method: 'mcpServer/elicitation/request',
        params: {
          threadId: 'native-session',
          turnId: mode === 'github-wrong-turn' ? 'old-turn' : `turn-${turn}`,
          serverName: mode === 'github-untrusted-server' ? 'github' : 'codex_apps',
          environmentId: null,
          mode: 'form',
          message: 'Approve a GitHub update?',
          requestedSchema: { type: 'object', properties: {} },
          _meta: {
            codex_approval_kind: 'mcp_tool_call',
            source: 'connector',
            tool_name,
            tool_params: { repository_full_name, ...args },
            persist: 'always',
          },
        },
      })
      return
    }
    if (mode.includes('approval') || mode === 'unknown-request') {
      pendingApproval = 'request-1'
      if (mode === 'file-approval')
        send({
          method: 'item/started',
          params: {
            threadId: 'native-session',
            turnId: `turn-${turn}`,
            item: {
              id: 'tool-1',
              type: 'fileChange',
              changes: [{ path: 'src/example.ts', diff: '@@ -1 +1 @@\n-old\n+new' }],
            },
          },
        })
      send({
        id: pendingApproval,
        method:
          mode === 'unknown-request'
            ? 'credentials/read'
            : mode === 'file-approval'
              ? 'item/fileChange/requestApproval'
              : 'item/commandExecution/requestApproval',
        params: {
          threadId: mode === 'wrong-scope-approval' ? 'other-session' : 'native-session',
          turnId: `turn-${turn}`,
          itemId: 'tool-1',
          command: 'pnpm test',
          reason: 'Verification',
          cwd: params?.cwd,
          ...(mode === 'file-approval' ? { kind: 'fileChange' } : {}),
        },
      })
      return
    }
    send({
      method: 'item/started',
      params: {
        threadId: 'native-session',
        turnId: `turn-${turn}`,
        item: { id: 'answer', type: 'agentMessage', text: '' },
      },
    })
    send({
      method: 'item/agentMessage/delta',
      params: {
        threadId: 'native-session',
        turnId: `turn-${turn}`,
        itemId: 'answer',
        delta: `Reply ${turn}`,
      },
    })
    send({
      method: 'item/completed',
      params: {
        threadId: 'native-session',
        turnId: `turn-${turn}`,
        item: { id: 'answer', type: 'agentMessage', text: `Reply ${turn}` },
      },
    })
    if (mode === 'failed') {
      send({
        method: 'turn/completed',
        params: {
          threadId: 'native-session',
          turn: {
            id: `turn-${turn}`,
            status: 'failed',
            error: { message: 'Provider unavailable' },
          },
        },
      })
    } else completed()
  } else if (method === 'turn/interrupt') {
    if (pendingTurnRequest !== undefined) {
      send({ id: pendingTurnRequest, result: { turn: { id: `turn-${turn}` } } })
      pendingTurnRequest = undefined
    }
    send({ id, result: {} })
    completed('interrupted')
  } else if (method === 'turn/steer') {
    send({ id, result: { turnId: `turn-${turn}` } })
    completed()
  }
})
