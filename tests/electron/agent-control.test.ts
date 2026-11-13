import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  startAgentControl,
  type ControlActions,
} from '../../apps/desktop/src/main/agent-control.mts'
import { CONTROL_ENV } from '../../server/agent/providers/control-env.ts'

const actions: ControlActions = {
  listHeals: async () => [{ id: 'h1' }],
  getHeal: async (id) => ({ id }),
  startHeal: async (input) => input,
  stopHeal: async (id) => ({ id, stopped: true }),
  resumeHeal: async (id) => ({ id }),
  listRepositories: async () => [],
  repositoryActivity: async (id) => ({ id }),
  healingSettings: async () => [],
  setHealingSettings: async (_id, settings) => settings,
  stopAllHealing: async () => 0,
  settings: async () => ({ autoMerge: false }),
  setAutoMerge: async (enabled) => ({ autoMerge: enabled }),
}

async function call(
  url: string,
  token: string,
  method: string,
  params?: Record<string, unknown>,
  headers?: Record<string, string>,
): Promise<{ status: number; body: Record<string, unknown> | null }> {
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...headers,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method,
      ...(params === undefined ? {} : { params }),
    }),
  })
  const text = await response.text()
  return { status: response.status, body: text.length === 0 ? null : JSON.parse(text) }
}

describe('agent control server', () => {
  it('lists read tools to a read token and refuses a change, and lets a full token act', async () => {
    const control = await startAgentControl(actions)
    try {
      const url = control.env[CONTROL_ENV.url] ?? ''
      const read = control.env[CONTROL_ENV.readToken] ?? ''
      const full = control.env[CONTROL_ENV.fullToken] ?? ''
      const listed = await call(url, read, 'tools/list')
      const result = listed.body?.result
      const tools = Array.isArray((result as { tools?: unknown } | undefined)?.tools)
        ? (result as { tools: { name?: string }[] }).tools
        : []
      const names = tools.map((tool) => tool.name)
      assert.ok(names.includes('list_heals'))
      assert.ok(!names.includes('start_heal'))
      const refused = await call(url, read, 'tools/call', {
        name: 'start_heal',
        arguments: { repositoryId: 'r', sourceSha: 'a'.repeat(40) },
      })
      assert.equal((refused.body?.result as { isError?: boolean } | undefined)?.isError, true)

      const acted = await call(url, full, 'tools/call', { name: 'list_heals', arguments: {} })
      const actedResult = acted.body?.result as { content?: { text?: string }[]; isError?: boolean }
      assert.equal(actedResult.isError, undefined)
      assert.match(actedResult.content?.[0]?.text ?? '', /h1/)

      assert.equal((await call(url, 'nope', 'tools/list')).status, 401)
      assert.equal(
        (await call(url, read, 'tools/list', undefined, { Origin: 'http://evil.example' })).status,
        403,
      )
    } finally {
      await control.close()
    }
  })
})
