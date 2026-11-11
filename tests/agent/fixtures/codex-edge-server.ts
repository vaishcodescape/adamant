import { createInterface } from 'node:readline'
import { spawn } from 'node:child_process'

type Request = {
  id?: number | string
  method?: string
  params?: Record<string, unknown>
  result?: unknown
  error?: unknown
}
const mode = process.env.ADAMANT_CODEX_EDGE_MODE ?? 'normal'
const send = (value: unknown) => process.stdout.write(`${JSON.stringify(value)}\n`)
const threadId = 'edge-session'
const turnId = 'edge-turn'
let turnRequestId: number | string | undefined
let pendingApproval: number | string | undefined

createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params, result, error } = JSON.parse(line) as Request
  if (!method) {
    if (id === pendingApproval) {
      send({
        method: 'item/agentMessage/delta',
        params: {
          threadId,
          turnId,
          itemId: 'approval-result',
          delta: JSON.stringify(result ?? error),
        },
      })
      send({
        method: 'turn/completed',
        params: { threadId, turn: { id: turnId, status: 'completed' } },
      })
      pendingApproval = undefined
    }
    return
  }
  if (method === 'initialize') {
    if (mode === 'missing-initialize-result') {
      send({ id })
      setTimeout(() => process.exit(0), 300)
    } else send({ id, result: {} })
  } else if (method === 'thread/start' || method === 'thread/resume') {
    send({
      id,
      result: {
        thread: { id: mode === 'mismatched-session' ? 'other-session' : threadId },
        cwd: mode === 'mismatched-cwd' ? `${String(params?.cwd)}-other` : params?.cwd,
      },
    })
  } else if (method === 'turn/start') {
    const turnParams = params ?? {}
    if (mode === 'missing-turn-result') {
      send({
        method: 'turn/started',
        params: { threadId, turn: { id: turnId, status: 'inProgress' } },
      })
      send({ id })
      setTimeout(() => process.exit(0), 300)
      return
    }
    if (mode === 'exit-on-turn') process.exit(23)
    if (mode === 'descendant-cleanup') {
      const child = spawn(
        process.execPath,
        [
          '-e',
          "process.on('SIGTERM', () => {}); process.stdout.write('ready\\n'); setInterval(() => {}, 1000)",
        ],
        { stdio: ['ignore', 'pipe', 'ignore'] },
      )
      child.stdout.on('data', (chunk: Buffer) => {
        if (!chunk.toString().includes('ready')) return
        send({
          method: 'turn/started',
          params: { threadId, turn: { id: turnId, status: 'inProgress' } },
        })
        send({
          method: 'item/agentMessage/delta',
          params: { threadId, turnId, itemId: 'child-pid', delta: String(child.pid) },
        })
        send({ id, result: { turn: { id: turnId } } })
        send({
          method: 'turn/completed',
          params: { threadId, turn: { id: turnId, status: 'completed' } },
        })
      })
      return
    }
    if (mode === 'hold-until-interrupt' || mode === 'ignore-interrupt') {
      turnRequestId = id
      send({
        method: 'turn/started',
        params: { threadId, turn: { id: turnId, status: 'inProgress' } },
      })
      if (mode === 'ignore-interrupt') send({ id, result: { turn: { id: turnId } } })
      if (mode === 'ignore-interrupt') return
      return
    }
    if (mode === 'ack-without-event') {
      send({ id, result: { turn: { id: turnId } } })
      return
    }
    if (mode === 'mismatched-turn') {
      send({
        method: 'turn/started',
        params: { threadId, turn: { id: turnId, status: 'inProgress' } },
      })
      send({ id, result: { turn: { id: 'different-turn' } } })
      return
    }
    if (mode === 'stale-events') {
      send({
        method: 'turn/started',
        params: { threadId, turn: { id: turnId, status: 'inProgress' } },
      })
      send({
        method: 'item/agentMessage/delta',
        params: { threadId, turnId: 'old-turn', itemId: 'stale', delta: 'stale' },
      })
      send({
        method: 'item/agentMessage/delta',
        params: { threadId: 'foreign-session', turnId, itemId: 'foreign', delta: 'foreign' },
      })
      send({
        method: 'turn/started',
        params: { threadId, turn: { id: 'old-turn', status: 'inProgress' } },
      })
      send({ id, result: { turn: { id: turnId } } })
      send({
        method: 'item/agentMessage/delta',
        params: { threadId, turnId, itemId: 'answer', delta: 'fresh' },
      })
      send({
        method: 'turn/completed',
        params: { threadId, turn: { id: turnId, status: 'completed' } },
      })
      return
    }
    send({
      method: 'turn/started',
      params: { threadId, turn: { id: turnId, status: 'inProgress' } },
    })
    if (mode === 'policy') {
      send({
        method: 'item/agentMessage/delta',
        params: { threadId, turnId, itemId: 'policy', delta: JSON.stringify(turnParams) },
      })
    }
    send({ id, result: { turn: { id: turnId } } })
    if (mode === 'approval-callback-error') {
      pendingApproval = 'approval-request'
      send({
        id: pendingApproval,
        method: 'item/commandExecution/requestApproval',
        params: { threadId, turnId, itemId: 'command', command: 'git status' },
      })
      return
    }
    if (mode === 'unsafe-approval') {
      pendingApproval = 'unsafe-approval-request'
      send({
        id: pendingApproval,
        method: 'item/commandExecution/requestApproval',
        params: {
          threadId,
          turnId,
          itemId: 'command',
          command: 'git status',
          kind: 'command',
          environmentId: 'untrusted-environment',
        },
      })
      return
    }
    if (
      [
        'split-token',
        'split-bearer',
        'split-private-key',
        'unterminated-private-key',
        'multiple-private-keys',
        'complete-then-unterminated-private-key',
      ].includes(mode)
    ) {
      const firstKey = `-----BEGIN PRIVATE KEY-----\n${'a'.repeat(24)}\n-----END PRIVATE KEY-----`
      const secondKey = `-----BEGIN RSA PRIVATE KEY-----\n${'b'.repeat(24)}\n-----END RSA PRIVATE KEY-----`
      const secrets: Record<string, string> = {
        'split-token': `Public answer ${'ghp_' + 'a'.repeat(32)}`,
        'split-bearer': `Public answer Bearer ${'b'.repeat(24)}`,
        'split-private-key':
          'Public answer\n-----BEGIN RSA PRIVATE KEY-----\nPRIVATE KEY DATA\n-----END RSA PRIVATE KEY-----',
        'unterminated-private-key':
          'Public answer\n-----BEGIN RSA PRIVATE KEY-----\nPRIVATE KEY DATA',
        'multiple-private-keys': `Public answer\n${firstKey}\n${secondKey}`,
        'complete-then-unterminated-private-key': `Public answer\n${firstKey}\n${secondKey.slice(0, secondKey.indexOf('-----END'))}`,
      }
      const message = secrets[mode] ?? ''
      const chunks = [3, 5, 2, 11]
      let offset = 0
      let part = 0
      while (offset < message.length) {
        const size = chunks[part++ % chunks.length] ?? 1
        send({
          method: 'item/agentMessage/delta',
          params: {
            threadId,
            turnId,
            itemId: 'answer',
            delta: message.slice(offset, offset + size),
          },
        })
        offset += size
      }
      send({
        method: 'item/completed',
        params: {
          threadId,
          turnId,
          item: { id: 'answer', type: 'agentMessage', text: message },
        },
      })
      send({
        method: 'turn/completed',
        params: { threadId, turn: { id: turnId, status: 'completed' } },
      })
      return
    }
    send({
      method: 'turn/completed',
      params: { threadId, turn: { id: turnId, status: 'completed' } },
    })
  } else if (method === 'turn/interrupt') {
    if (mode === 'ignore-interrupt') return
    if (turnRequestId !== undefined) {
      send({ id: turnRequestId, result: { turn: { id: turnId } } })
      turnRequestId = undefined
    }
    send({ id, result: {} })
    send({
      method: 'turn/completed',
      params: { threadId, turn: { id: turnId, status: 'interrupted' } },
    })
  }
})
