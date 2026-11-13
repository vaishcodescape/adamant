import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { installBrowserStubs } from '../../helpers/renderer-env.ts'

installBrowserStubs()
const SRC = '../../../apps/desktop/src/renderer'
const {
  cpuCoresLabel,
  cpuSharePercent,
  isCpuWarning,
  memorySharePercent,
  resourceProcessRow,
  resourceProcessRows,
} = await import(`${SRC}/lib/resources/resource-processes.ts`)
const { computeInitials } = await import(`${SRC}/lib/auth/compute-initials.ts`)

const system = { cpuCount: 8, totalMemoryBytes: 8 * 1024 ** 3, freeMemoryBytes: 1024 ** 3 }
const MB = 1024 ** 2

const usage = {
  cpuPercent: 48,
  memoryBytes: 400 * MB,
  processCount: 4,
  system,
  processes: [
    { pid: 10, type: 'Browser', name: null, cpuPercent: 2, memoryBytes: 60 * MB },
    { pid: 11, type: 'Tab', name: null, cpuPercent: 40, memoryBytes: 250 * MB },
    { pid: 12, type: 'GPU', name: null, cpuPercent: 6, memoryBytes: 80 * MB },
    { pid: 13, type: 'Utility', name: 'Network Service', cpuPercent: 0, memoryBytes: 10 * MB },
  ],
}

const labels = (sort: string, query: string): string[] =>
  resourceProcessRows(usage, sort, query).map((row: { label: string }) => row.label)

describe('resource shares', () => {
  it('prints CPU as a share of the whole machine, with the busy cores for the hover', () => {
    assert.equal(cpuSharePercent(48, system), 6)
    assert.equal(cpuCoresLabel(48, system), '0.5 of 8 cores')
    assert.equal(memorySharePercent(2 * 1024 ** 3, system), 25)
  })

  it('has no share to print when the machine reports no cores or no memory', () => {
    const unknown = { cpuCount: 0, totalMemoryBytes: 0, freeMemoryBytes: 0 }
    assert.equal(cpuSharePercent(48, unknown), null)
    assert.equal(cpuCoresLabel(48, unknown), null)
    assert.equal(memorySharePercent(MB, unknown), null)
  })

  it('warns at 85% of the machine, and never without a reading', () => {
    assert.equal(isCpuWarning(84.9), false)
    assert.equal(isCpuWarning(85), true)
    assert.equal(isCpuWarning(null), false)
  })
})

describe('resource process rows', () => {
  it('calls the browser process Main and a tab Renderer, and names a utility by its job', () => {
    assert.deepEqual(resourceProcessRow(usage.processes[0]), {
      pid: 10,
      label: 'Main',
      kind: null,
      cpuPercent: 2,
      memoryBytes: 60 * MB,
    })
    assert.equal(resourceProcessRow(usage.processes[1]).label, 'Renderer')
    const utility = resourceProcessRow(usage.processes[3])
    assert.deepEqual([utility.label, utility.kind], ['Network Service', 'Utility'])
  })

  it('keeps the word Electron used for a process type it does not know', () => {
    const row = resourceProcessRow({
      pid: 1,
      type: 'Pepper Plugin',
      name: null,
      cpuPercent: 0,
      memoryBytes: 0,
    })
    assert.deepEqual([row.label, row.kind], ['Pepper Plugin', null])
  })

  it('orders by memory, by CPU, or by name', () => {
    assert.deepEqual(labels('memory', ''), ['Renderer', 'GPU', 'Main', 'Network Service'])
    assert.deepEqual(labels('cpu', ''), ['Renderer', 'GPU', 'Main', 'Network Service'])
    assert.deepEqual(labels('name', ''), ['GPU', 'Main', 'Network Service', 'Renderer'])
  })

  it('searches the label, the kind and the pid, ignoring case and outer spaces', () => {
    assert.deepEqual(labels('memory', '  rend '), ['Renderer'])
    assert.deepEqual(labels('memory', 'utility'), ['Network Service'])
    assert.deepEqual(labels('memory', '12'), ['GPU'])
    assert.deepEqual(labels('memory', 'nothing-here'), [])
  })
})

describe('computeInitials', () => {
  it('takes two letters of a single word, and the first of the first and last parts', () => {
    assert.equal(computeInitials('vaishcodescape', ''), 'VA')
    assert.equal(computeInitials('demo-developer', ''), 'DD')
    assert.equal(computeInitials('Ada Lovelace King', ''), 'AK')
  })

  it('falls back to the name in the email, then to a question mark', () => {
    assert.equal(computeInitials('  ', 'grace.hopper@example.com'), 'GH')
    assert.equal(computeInitials('', ''), '?')
  })
})
