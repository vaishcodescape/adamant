export interface ConfusionMatrix {
  readonly tp: number
  readonly fp: number
  readonly tn: number
  readonly fn: number
  readonly precision: number
  readonly recall: number
  readonly f1: number
  readonly falsePositiveRate: number
  readonly accuracy: number
}

export interface LatencySummary {
  readonly count: number
  readonly minMs: number
  readonly meanMs: number
  readonly p50Ms: number
  readonly p95Ms: number
  readonly maxMs: number
  readonly totalMs: number
}

function round4(n: number): number {
  return Math.round(n * 10_000) / 10_000
}

export function computeConfusionMatrix(counts: {
  tp: number
  fp: number
  tn: number
  fn: number
}): ConfusionMatrix {
  const { tp, fp, tn, fn } = counts
  const total = tp + fp + tn + fn
  // Flagging nothing is only perfect precision when there was nothing to flag.
  const precision = tp + fp === 0 ? (fn === 0 ? 1 : 0) : tp / (tp + fp)
  const recall = tp + fn === 0 ? 1 : tp / (tp + fn)
  const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall)
  const falsePositiveRate = fp + tn === 0 ? 0 : fp / (fp + tn)
  const accuracy = total === 0 ? 1 : (tp + tn) / total
  return {
    tp,
    fp,
    tn,
    fn,
    precision: round4(precision),
    recall: round4(recall),
    f1: round4(f1),
    falsePositiveRate: round4(falsePositiveRate),
    accuracy: round4(accuracy),
  }
}

export function computeLatencySummary(durationsMs: readonly number[]): LatencySummary {
  if (durationsMs.length === 0) {
    return { count: 0, minMs: 0, meanMs: 0, p50Ms: 0, p95Ms: 0, maxMs: 0, totalMs: 0 }
  }
  const sorted = [...durationsMs].sort((a, b) => a - b)
  const totalMs = sorted.reduce((acc, v) => acc + v, 0)
  const percentile = (p: number) => {
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))
    return Math.round((sorted[idx] ?? 0) * 100) / 100
  }
  return {
    count: sorted.length,
    minMs: Math.round((sorted[0] ?? 0) * 100) / 100,
    meanMs: Math.round((totalMs / sorted.length) * 100) / 100,
    p50Ms: percentile(0.5),
    p95Ms: percentile(0.95),
    maxMs: Math.round((sorted[sorted.length - 1] ?? 0) * 100) / 100,
    totalMs: Math.round(totalMs * 100) / 100,
  }
}
