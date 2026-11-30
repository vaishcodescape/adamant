import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import {
  formatSecurityDemoMarkdown,
  runSecurityDemonstration,
} from '../server/security/demonstrate.ts'

const outArgIndex = process.argv.indexOf('--out')
const outDir = resolve(
  outArgIndex >= 0 && outArgIndex + 1 < process.argv.length
    ? (process.argv[outArgIndex + 1] ?? 'docs/epics/e6/us-12')
    : 'docs/epics/e6/us-12',
)

const report = await runSecurityDemonstration()
const markdown = formatSecurityDemoMarkdown(report)

await mkdir(outDir, { recursive: true })
const jsonPath = resolve(outDir, 'security-demo-results.json')
const mdPath = resolve(outDir, 'security-demo-report.md')
await writeFile(jsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
await writeFile(mdPath, markdown, 'utf8')

console.log(
  `US-12 Security Property Demo: overallPassed=${report.overallPassed} (static=${report.staticDetection.passed}, liveHttp=${report.liveHttpComparison.passed}, workflow=${report.policyAndWorkflowGates.passed})`,
)
console.log(`JSON written to: ${jsonPath}`)
console.log(`Markdown written to: ${mdPath}`)

if (!report.overallPassed) {
  process.exitCode = 1
}
