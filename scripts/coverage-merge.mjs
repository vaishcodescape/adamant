// Merges the line coverage of the three test runners into one report:
//   reports/coverage/node/lcov.info           backend, contracts, desktop main + preload (c8)
//   reports/coverage/renderer-node/lcov.info  renderer logic under node --test (c8)
//   reports/coverage/gui/lcov.info            renderer components under Vitest
// A file reported by several runners keeps the line map of the first report that lists it
// (Vitest's map leaves out type-only lines, so the GUI report goes first), and a line counts
// as covered when any runner executed it. Writes reports/coverage/combined/{lcov.info,summary.md}.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { relative, resolve } from 'node:path'

const root = process.cwd()
const reports = [
  ['GUI (Vitest)', 'reports/coverage/gui/lcov.info'],
  ['Renderer logic (node --test)', 'reports/coverage/renderer-node/lcov.info'],
  ['Backend + desktop main (node --test)', 'reports/coverage/node/lcov.info'],
]

/** @returns {Map<string, Map<number, number>>} file -> line -> hits */
function parseLcov(text) {
  const files = new Map()
  let lines = null
  for (const raw of text.split(/\r?\n/)) {
    if (raw.startsWith('SF:')) {
      const file = relative(root, resolve(root, raw.slice(3)))
        .split('\\')
        .join('/')
      lines = new Map()
      files.set(file, lines)
    } else if (raw.startsWith('DA:') && lines) {
      const [line, hits] = raw.slice(3).split(',')
      lines.set(Number(line), Number(hits))
    } else if (raw === 'end_of_record') {
      lines = null
    }
  }
  return files
}

const merged = new Map()
const used = []
for (const [label, file] of reports) {
  if (!existsSync(file)) {
    console.warn(`skipped ${label}: ${file} is missing`)
    continue
  }
  used.push(`${label}: \`${file}\``)
  for (const [path, lines] of parseLcov(readFileSync(file, 'utf8'))) {
    const known = merged.get(path)
    if (!known) {
      merged.set(path, new Map(lines))
      continue
    }
    for (const [line, hits] of lines) {
      if (known.has(line)) known.set(line, known.get(line) + hits)
    }
  }
}

const areas = [
  ['Server (API, worker, agent, security, sandbox)', (p) => p.startsWith('server/')],
  ['Shared contracts', (p) => p.startsWith('packages/')],
  ['Desktop main + preload', (p) => /^apps\/desktop\/src\/(main|preload)\//.test(p)],
  ['Desktop renderer (UI)', (p) => p.startsWith('apps/desktop/src/renderer/')],
]
const tally = new Map(areas.map(([name]) => [name, { covered: 0, total: 0 }]))
const total = { covered: 0, total: 0 }
let lcov = ''
for (const [path, lines] of [...merged].sort(([a], [b]) => a.localeCompare(b))) {
  const covered = [...lines.values()].filter((hits) => hits > 0).length
  const area = areas.find(([, test]) => test(path))?.[0]
  if (area) {
    tally.get(area).covered += covered
    tally.get(area).total += lines.size
  }
  total.covered += covered
  total.total += lines.size
  lcov += `SF:${path}\n`
  for (const [line, hits] of [...lines].sort(([a], [b]) => a - b)) lcov += `DA:${line},${hits}\n`
  lcov += `LF:${lines.size}\nLH:${covered}\nend_of_record\n`
}

const pct = ({ covered, total: all }) =>
  all === 0 ? '—' : `${((covered / all) * 100).toFixed(1)}%`
const rows = [...tally].map(([name, t]) => `| ${name} | ${t.covered} / ${t.total} | ${pct(t)} |`)
const summary = [
  '# Combined line coverage',
  '',
  'Sources:',
  ...used.map((line) => `- ${line}`),
  '',
  '| Area | Lines covered | Coverage |',
  '| --- | --- | --- |',
  ...rows,
  `| **All code** | **${total.covered} / ${total.total}** | **${pct(total)}** |`,
  '',
].join('\n')

mkdirSync('reports/coverage/combined', { recursive: true })
writeFileSync('reports/coverage/combined/lcov.info', lcov)
writeFileSync('reports/coverage/combined/summary.md', summary)
console.log(summary)
