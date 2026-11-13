// `import type` only: the tests run this file without a bundler (see validate.mts).
import type { ResourceProcess, ResourceSystem, ResourceUsage } from '@adamant/desktop-contract'

/**
 * The slice of Electron's `ProcessMetric` the reading uses. Declared structurally so the sums
 * can be tested without an Electron runtime.
 */
export interface ProcessMetricLike {
  pid: number
  type: string
  name?: string
  serviceName?: string
  cpu: { percentCPUUsage: number }
  /** `workingSetSize` is in kilobytes. */
  memory: { workingSetSize: number }
}

const finite = (value: number): number => (Number.isFinite(value) && value > 0 ? value : 0)

function resourceProcess(metric: ProcessMetricLike): ResourceProcess {
  const name = metric.name ?? metric.serviceName ?? null
  return {
    pid: metric.pid,
    type: metric.type,
    name: name !== null && name.length > 0 ? name : null,
    cpuPercent: finite(metric.cpu.percentCPUUsage),
    memoryBytes: finite(metric.memory.workingSetSize) * 1024,
  }
}

/** Electron's per-process metrics as one reading: the processes, and their totals. */
export function summarizeResourceUsage(
  metrics: readonly ProcessMetricLike[],
  system: ResourceSystem,
): ResourceUsage {
  const processes = metrics.map(resourceProcess)
  return {
    cpuPercent: processes.reduce((sum, process) => sum + process.cpuPercent, 0),
    memoryBytes: processes.reduce((sum, process) => sum + process.memoryBytes, 0),
    processCount: processes.length,
    processes,
    system,
  }
}
