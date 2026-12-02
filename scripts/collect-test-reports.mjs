// Copies the test reports worth keeping from reports/ (ignored by git) into docs/testing/reports/,
// without this computer's paths:
//   coverage-summary.md, coverage-by-suite/*.json  line coverage per suite and combined (pnpm coverage:merge)
//   mutation.html, mutation-summary.md
//                                          Stryker: the shared run, with redact.ts taken from its
//                                          own run (pnpm test:mutate:redact) when there is one
//   junit/*.xml                            test results of the last runs that wrote JUnit
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { join, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import sharedConfig from '../stryker.config.mjs'
import redactConfig from '../stryker.redact.config.mjs'

const root = process.cwd()
const out = 'docs/testing/reports'
mkdirSync(join(out, 'coverage-by-suite'), { recursive: true })
mkdirSync(join(out, 'junit'), { recursive: true })

/** A path as a report can spell it: a file URL, JSON-escaped, native, or with forward slashes. */
const spellings = (path) => [
  pathToFileURL(path).href,
  path.split(sep).join('\\\\'),
  path,
  path.split(sep).join('/'),
]
/** Text with this computer's checkout written as `.` and its home folder as `~`. */
function scrub(text) {
  let clean = text
  for (const [path, stand] of [
    [root, '.'],
    [homedir(), '~'],
  ]) {
    for (const spelling of spellings(path)) clean = clean.split(spelling).join(stand)
  }
  return clean
}

// Coverage: totals and per-file percentages, keyed by repository path.
for (const suite of ['node', 'renderer-node', 'gui']) {
  const file = `reports/coverage/${suite}/coverage-summary.json`
  if (!existsSync(file)) continue
  const summary = JSON.parse(readFileSync(file, 'utf8'))
  const kept = {}
  for (const [path, value] of Object.entries(summary)) {
    const key = path === 'total' ? path : relative(root, resolve(root, path)).split(sep).join('/')
    kept[key] = value
  }
  writeFileSync(
    join(out, 'coverage-by-suite', `${suite}-summary.json`),
    `${JSON.stringify(kept, null, 1)}\n`,
  )
}
if (existsSync('reports/coverage/combined/summary.md')) {
  copyFileSync('reports/coverage/combined/summary.md', join(out, 'coverage-summary.md'))
}

// Mutation testing.
const shared = 'reports/mutation/mutation.json'
if (existsSync(shared)) {
  const report = JSON.parse(readFileSync(shared, 'utf8'))
  // Only files the configs still mutate: a report from an older config can name others.
  const targets = new Set([...sharedConfig.mutate, ...redactConfig.mutate])
  for (const path of Object.keys(report.files)) {
    if (!targets.has(path.split(sep).join('/'))) delete report.files[path]
  }
  const alone = 'reports/mutation/redact.json'
  if (existsSync(alone)) {
    const redact = JSON.parse(readFileSync(alone, 'utf8'))
    for (const [path, file] of Object.entries(redact.files)) report.files[path] = file
  }
  delete report.projectRoot
  delete report.config
  // A killed mutant keeps the failing test's output, which quotes the fake keys and tokens the
  // redaction tests use; secret scanning would read them as real ones.
  for (const file of Object.values(report.files)) {
    for (const mutant of file.mutants) delete mutant.statusReason
  }
  const json = scrub(JSON.stringify(report))

  const html = readFileSync('reports/mutation/mutation.html', 'utf8')
  const start = html.indexOf('app.report = ')
  const end = html.indexOf('\n', start)
  if (start === -1 || end === -1) throw new Error('mutation.html has no embedded report')
  writeFileSync(
    join(out, 'mutation.html'),
    `${html.slice(0, start)}app.report = ${json};${html.slice(end)}`,
  )

  const rows = []
  const total = { killed: 0, timeout: 0, survived: 0, noCoverage: 0 }
  for (const [path, file] of Object.entries(report.files).sort(([a], [b]) => a.localeCompare(b))) {
    const count = { killed: 0, timeout: 0, survived: 0, noCoverage: 0 }
    for (const mutant of file.mutants) {
      if (mutant.status === 'Killed') count.killed++
      else if (mutant.status === 'Timeout') count.timeout++
      else if (mutant.status === 'Survived') count.survived++
      else if (mutant.status === 'NoCoverage') count.noCoverage++
    }
    for (const key of Object.keys(total)) total[key] += count[key]
    rows.push([path.split(sep).join('/'), count])
  }
  const score = (c) => {
    const valid = c.killed + c.timeout + c.survived + c.noCoverage
    return valid === 0 ? '—' : `${(((c.killed + c.timeout) / valid) * 100).toFixed(1)}%`
  }
  const line = (name, c) =>
    `| ${name} | ${c.killed + c.timeout + c.survived + c.noCoverage} | ${c.killed} | ${c.timeout} | ${c.survived} | ${score(c)} |`
  writeFileSync(
    join(out, 'mutation-summary.md'),
    [
      '# Mutation testing (Stryker)',
      '',
      '| File | Mutants | Killed | Timed out | Survived | Score |',
      '| --- | --- | --- | --- | --- | --- |',
      ...rows.map(([path, c]) => line(`\`${path}\``, c)),
      line('**All files**', total),
      '',
    ].join('\n'),
  )
}

// JUnit results.
if (existsSync('reports/junit')) {
  for (const name of readdirSync('reports/junit').filter((file) => file.endsWith('.xml'))) {
    writeFileSync(
      join(out, 'junit', name),
      scrub(readFileSync(join('reports/junit', name), 'utf8')),
    )
  }
}

console.log(`Reports copied to ${out}`)
