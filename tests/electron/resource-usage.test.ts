import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  summarizeResourceUsage,
  type ProcessMetricLike,
} from '../../apps/desktop/src/main/resource-usage.mts'

const system = { cpuCount: 8, totalMemoryBytes: 16 * 1024 ** 3, freeMemoryBytes: 4 * 1024 ** 3 }

function metric(overrides: Partial<ProcessMetricLike>): ProcessMetricLike {
  return {
    pid: 1,
    type: 'Browser',
    cpu: { percentCPUUsage: 0 },
    memory: { workingSetSize: 0 },
    ...overrides,
  }
}

describe('summarizeResourceUsage', () => {
  it('sums every process and keeps each one behind the totals', () => {
    const usage = summarizeResourceUsage(
      [
        metric({
          pid: 10,
          type: 'Browser',
          cpu: { percentCPUUsage: 1.5 },
          memory: { workingSetSize: 2048 },
        }),
        metric({
          pid: 11,
          type: 'Tab',
          cpu: { percentCPUUsage: 12 },
          memory: { workingSetSize: 4096 },
        }),
      ],
      system,
    )
    assert.equal(usage.cpuPercent, 13.5)
    // `workingSetSize` is kilobytes.
    assert.equal(usage.memoryBytes, (2048 + 4096) * 1024)
    assert.equal(usage.processCount, 2)
    assert.deepEqual(
      usage.processes.map((process) => [process.pid, process.type, process.memoryBytes]),
      [
        [10, 'Browser', 2048 * 1024],
        [11, 'Tab', 4096 * 1024],
      ],
    )
    assert.deepEqual(usage.system, system)
  })

  it('names a utility process by its name, then its service, and leaves the rest unnamed', () => {
    const usage = summarizeResourceUsage(
      [
        metric({
          pid: 1,
          type: 'Utility',
          name: 'Network Service',
          serviceName: 'network.mojom.NetworkService',
        }),
        metric({ pid: 2, type: 'Utility', serviceName: 'audio.mojom.AudioService' }),
        metric({ pid: 3, type: 'GPU', name: '' }),
      ],
      system,
    )
    assert.deepEqual(
      usage.processes.map((process) => process.name),
      ['Network Service', 'audio.mojom.AudioService', null],
    )
  })

  it('counts a reading Electron could not take as zero rather than poisoning the sum', () => {
    const usage = summarizeResourceUsage(
      [
        metric({ pid: 1, cpu: { percentCPUUsage: Number.NaN }, memory: { workingSetSize: -1 } }),
        metric({ pid: 2, cpu: { percentCPUUsage: 3 }, memory: { workingSetSize: 100 } }),
      ],
      system,
    )
    assert.equal(usage.cpuPercent, 3)
    assert.equal(usage.memoryBytes, 100 * 1024)
  })

  it('is an empty reading when there are no processes', () => {
    const usage = summarizeResourceUsage([], system)
    assert.deepEqual(
      [usage.cpuPercent, usage.memoryBytes, usage.processCount, usage.processes],
      [0, 0, 0, []],
    )
  })
})
