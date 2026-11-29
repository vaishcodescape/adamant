import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { registerHooks } from 'node:module'
import { it } from 'node:test'

it('keeps concurrent starts and snapshot lookups scoped to their workspace', async () => {
  const moduleUrl = new URL('../../apps/desktop/src/main/agent-prompts.ts', import.meta.url).href
  const adapters = new Map([
    ['./local-host-client', 'export {}'],
    ['./workspace-files', 'export const getWorkspaceFolder = async path => ({ path })'],
    ['./agent-attachments', 'export const resolveAgentAttachments = async () => []'],
    ['./slash-commands', 'export const expandPrompt = async text => ({ text })'],
    ['./repository-activity.mjs', 'export const loadFailedJobLogs = async () => []'],
  ])
  const hook = registerHooks({
    resolve(name, context, next) {
      if (context.parentURL === moduleUrl && name === './workspace-edit') {
        return { url: new URL('./workspace-edit.ts', moduleUrl).href, shortCircuit: true }
      }
      const adapter = context.parentURL === moduleUrl ? adapters.get(name) : undefined
      return adapter === undefined
        ? next(name, context)
        : { url: 'data:text/javascript,' + encodeURIComponent(adapter), shortCircuit: true }
    },
  })
  try {
    const api = await import(moduleUrl)
    const folder = process.cwd()
    const repository = { id: randomUUID(), path: folder, maxAgents: 2 }
    const workflow = {
      id: randomUUID(),
      repositoryId: repository.id,
      status: 'running',
      baseSha: 'a'.repeat(40),
    }
    let starts = 0
    let outage = false
    let cancellations = 0
    const tasks: Array<{ name: string; status: string; output: { summary: string } }> = []
    const host = {
      async request(request: { method: string }) {
        switch (request.method) {
          case 'repositories':
            return [repository]
          case 'start':
            starts++
            return workflow
          case 'snapshot':
            if (outage) throw new Error('Repository host restarted')
            return { workflow, tasks }
          case 'cancel':
            cancellations++
            workflow.status = 'cancelled'
            return undefined
          default:
            throw new Error('Unexpected host request ' + request.method)
        }
      },
    }
    const request = {
      folderPath: folder,
      messageId: randomUUID(),
      text: 'Read the README',
      mode: 'plan',
      access: 'supervised',
      provider: 'codex',
    }
    const turns = await Promise.all([
      api.startAgentPrompt(host, request),
      api.startAgentPrompt(host, { ...request, messageId: randomUUID() }),
    ])
    assert.equal(starts, 1)
    assert.equal(turns[1].messageId, turns[0].messageId)
    const activeId = turns[0].messageId
    assert.equal((await api.getAgentPrompt(host, folder, randomUUID())).state, 'none')
    assert.equal((await api.getAgentPrompt(host, folder + '-other', activeId)).state, 'none')
    outage = true
    await assert.rejects(api.getAgentPrompt(host, folder, activeId), /host restarted/)
    outage = false
    assert.equal((await api.getAgentPrompt(host, folder, activeId)).runId, workflow.id)
    tasks.push({
      name: 'plan',
      status: 'succeeded',
      output: { summary: '```tasks\n[{"name":"review","prompt":"Read the README"}]\n```' },
    })
    await api.getAgentPrompt(host, folder, activeId)
    const confirm = { ...request, messageId: activeId }
    await assert.rejects(
      api.startAgentTasks(host, { ...confirm, folderPath: folder + '-other' }),
      /no plan/i,
    )
    await api.startAgentTasks(host, confirm)
    assert.equal((await api.getAgentTasks(host, folder + '-other', activeId)).state, 'none')
    assert.equal((await api.cancelAgentTasks(host, folder + '-other', activeId)).state, 'none')
    assert.equal((await api.cancelAgentPrompt(host, folder, randomUUID())).state, 'none')
    assert.equal((await api.cancelAgentPrompt(host, folder + '-other', activeId)).state, 'none')
    assert.equal(cancellations, 0)
    assert.equal((await api.cancelAgentPrompt(host, folder, activeId)).state, 'cancelled')
    assert.equal(cancellations, 1)
  } finally {
    hook.deregister()
  }
})
