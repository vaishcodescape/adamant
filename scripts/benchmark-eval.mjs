import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { formatBenchmarkMarkdown, shouldFailStrictBenchmark } from '../server/eval/report.ts'
import { runAllBenchmarks } from '../server/eval/runner.ts'

function readArg(flag) {
  const index = process.argv.indexOf(flag)
  const value = index >= 0 ? process.argv[index + 1] : undefined
  if (index >= 0 && (value === undefined || value.startsWith('--'))) {
    throw new Error(`${flag} needs a value`)
  }
  return value ?? null
}

const outDir = resolve(readArg('--out') ?? 'docs/epics/e6/us-11')
const strict = process.argv.includes('--strict')

const report = await runAllBenchmarks()
const markdown = formatBenchmarkMarkdown(report)

await mkdir(outDir, { recursive: true })
const jsonPath = resolve(outDir, 'benchmark-results.json')
const mdPath = resolve(outDir, 'benchmark-report.md')
await writeFile(jsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
await writeFile(mdPath, markdown, 'utf8')

console.log(
  `US-11 Benchmark Complete: Triage ${report.triage.passed}/${report.triage.total}, Policy ${report.policy.passed}/${report.policy.total}, E2E Git Loop ${report.e2eGitLoop.passed}/${report.e2eGitLoop.total}`,
)
console.log(`JSON written to: ${jsonPath}`)
console.log(`Markdown written to: ${mdPath}`)

if (strict && shouldFailStrictBenchmark(report)) {
  process.exitCode = 1
}
