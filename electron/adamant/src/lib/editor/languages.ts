import { type LanguageSupport } from '@codemirror/language'

/**
 * Which grammar a file opens with, by its name. Each grammar is its own chunk, loaded the first
 * time a file of that kind opens, so the editor costs nothing at startup and only what is used.
 * Grammars give highlighting, indentation, folding and bracket matching; diagnostics, go to
 * definition and the like come from a language server, which is a separate layer.
 */

type Loader = () => Promise<LanguageSupport>

const typescript: Loader = async () =>
  (await import('@codemirror/lang-javascript')).javascript({ typescript: true })
const tsx: Loader = async () =>
  (await import('@codemirror/lang-javascript')).javascript({ typescript: true, jsx: true })
const javascript: Loader = async () => (await import('@codemirror/lang-javascript')).javascript()
const jsx: Loader = async () =>
  (await import('@codemirror/lang-javascript')).javascript({ jsx: true })
const json: Loader = async () => (await import('@codemirror/lang-json')).json()
const css: Loader = async () => (await import('@codemirror/lang-css')).css()
const html: Loader = async () => (await import('@codemirror/lang-html')).html()
const markdown: Loader = async () => (await import('@codemirror/lang-markdown')).markdown()
const python: Loader = async () => (await import('@codemirror/lang-python')).python()
const rust: Loader = async () => (await import('@codemirror/lang-rust')).rust()
const yaml: Loader = async () => (await import('@codemirror/lang-yaml')).yaml()
const sql: Loader = async () => (await import('@codemirror/lang-sql')).sql()
const go: Loader = async () => (await import('@codemirror/lang-go')).go()

const BY_EXTENSION: Readonly<Record<string, Loader>> = {
  ts: typescript,
  mts: typescript,
  cts: typescript,
  tsx,
  js: javascript,
  mjs: javascript,
  cjs: javascript,
  jsx,
  json,
  jsonc: json,
  css,
  scss: css,
  html,
  htm: html,
  md: markdown,
  mdx: markdown,
  py: python,
  rs: rust,
  yml: yaml,
  yaml,
  sql,
  go,
}

const BY_NAME: Readonly<Record<string, Loader>> = {
  'tsconfig.json': json,
  '.eslintrc': json,
  '.prettierrc': json,
}

/** The grammar's loader for a path, or null for a file shown as plain text. */
export function languageLoaderFor(path: string): Loader | null {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase()
  const named = BY_NAME[name]
  if (named !== undefined) return named
  const dot = name.lastIndexOf('.')
  if (dot <= 0) return null
  return BY_EXTENSION[name.slice(dot + 1)] ?? null
}

/** A short name for the status line: "TypeScript", "Plain text". */
export function languageLabelFor(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase()
  const extension = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : ''
  return LABELS[extension] ?? 'Plain text'
}

const LABELS: Readonly<Record<string, string>> = {
  ts: 'TypeScript',
  mts: 'TypeScript',
  cts: 'TypeScript',
  tsx: 'TypeScript JSX',
  js: 'JavaScript',
  mjs: 'JavaScript',
  cjs: 'JavaScript',
  jsx: 'JavaScript JSX',
  json: 'JSON',
  jsonc: 'JSON',
  css: 'CSS',
  scss: 'SCSS',
  html: 'HTML',
  htm: 'HTML',
  md: 'Markdown',
  mdx: 'MDX',
  py: 'Python',
  rs: 'Rust',
  yml: 'YAML',
  yaml: 'YAML',
  sql: 'SQL',
  go: 'Go',
}
