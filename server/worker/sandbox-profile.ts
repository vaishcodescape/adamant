import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { type SandboxOutcome } from '../agent/deps.ts'
import { NO_FAILED_CHECKS } from './failed-steps.ts'
import { DEFAULT_SANDBOX_IMAGE, type DockerSandboxProvider } from './sandbox-provider.ts'

export const DEFAULT_NODE_INSTALL = 'npm ci --no-audit --no-fund'
export const DEFAULT_NODE_TEST = 'npm test'

export interface SandboxSettings {
  readonly image: string
  readonly installCommand: string
  readonly testCommand: string
  readonly workdir?: string
  /** Absent: the sandbox's default, the Node image's `node` user. */
  readonly user?: string
  /** Set on every container of the run, install and tests alike. */
  readonly env?: Readonly<Record<string, string>>
}

const exists = (target: string) =>
  fs.access(target).then(
    () => true,
    () => false,
  )

/**
 * The sandbox commands for this checkout. ADAMANT_SANDBOX_* describe an npm project,
 * and running `npm ci` against a pnpm repository, or `npm test` against a Python one,
 * fails every candidate however right the fix is. So the checkout decides, and a
 * value someone configured away from the default stays theirs.
 * ADAMANT_SANDBOX_PROFILE=fixed turns detection off.
 */
export async function detectSandboxSettings(
  workspacePath: string,
  requested: SandboxSettings,
  env = process.env,
): Promise<SandboxSettings> {
  if (env.ADAMANT_SANDBOX_PROFILE === 'fixed') return requested
  const workflows = await workflowTexts(workspacePath)
  const configured = requested.workdir
    ? requested
    : await withWorkflowWorkdir(workspacePath, requested, workflows)
  const root = configured.workdir ? path.join(workspacePath, configured.workdir) : workspacePath
  const has = (name: string) => exists(path.join(root, name))
  if (await has('package.json')) return nodeSettings(root, configured, workflows)

  const [pyproject, setupPy, requirements, devRequirements] = await Promise.all([
    has('pyproject.toml'),
    has('setup.py'),
    has('requirements.txt'),
    has('requirements-dev.txt'),
  ])
  if (!pyproject && !setupPy && !requirements) return configured

  const extras = pyproject && (await hasDevExtra(path.join(root, 'pyproject.toml')))
  const packages = [
    ...(pyproject || setupPy ? [extras ? '-e ".[dev]"' : '-e .'] : []),
    ...(requirements ? ['-r requirements.txt'] : []),
    ...(devRequirements ? ['-r requirements-dev.txt'] : []),
    // Most projects test with it; a project that already lists it loses nothing.
    'pytest',
  ]
  return {
    image: `python:${await pythonVersion(workspacePath)}-slim`,
    // Install and tests run in separate containers, and only the worktree is shared,
    // so the environment lives in it. The commit holds only the staged candidate.
    installCommand: `python -m venv --clear ${VENV} && ${VENV}/bin/pip install --quiet --disable-pip-version-check ${packages.join(' ')}`,
    testCommand: `${VENV}/bin/python -m pytest -q`,
    // A workflow step says `pytest` or `ruff check .`, and expects them on PATH.
    env: {
      PATH: `/workspace/${configured.workdir ? `${configured.workdir}/` : ''}${VENV}/bin:/usr/local/bin:/usr/local/sbin:/usr/sbin:/usr/bin:/sbin:/bin`,
    },
    // The python images have no `node` user. 1000 is the uid that user has. It has
    // no home directory, so the sandbox points pip at the repository's cache mount
    // or, without one, tells it not to cache (PIP_NO_CACHE_DIR).
    user: PYTHON_USER,
    ...(configured.workdir ? { workdir: configured.workdir } : {}),
  }
}

const VENV = '.adamant-venv'
const TOOLS = '.adamant-tools'
/**
 * What the sandbox keeps in the worktree between candidates. The run's git excludes
 * it (GitWorkspace.init): `clean -fd` between candidates otherwise deletes only the
 * parts a repository's .gitignore does not cover (Python's template ignores `lib/`),
 * leaving a venv with no `bin/python` that the install reuse still trusts.
 */
export const SANDBOX_OWNED_PATHS = [`/${VENV}/`, `/${TOOLS}/`]
const PYTHON_USER = '1000:1000'

/** The PATH Node images set, after the package manager the install put in the worktree. */
const TOOLS_PATH = `/workspace/${TOOLS}/node_modules/.bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`

/** Newest Node images ship neither Yarn nor Corepack, and tests run with no network. */
const installTool = (spec: string) =>
  `npm install --no-audit --no-fund --no-save --prefix /workspace/${TOOLS} ${spec}`

const PROJECT_MANIFESTS = ['package.json', 'pyproject.toml', 'setup.py', 'requirements.txt']
const DEFAULT_PNPM = '10'
const DEFAULT_YARN_CLASSIC = '1.22.22'
const DEFAULT_YARN_BERRY = '4'

async function workflowTexts(workspacePath: string): Promise<string[]> {
  const dir = path.join(workspacePath, '.github', 'workflows')
  const names = await fs.readdir(dir).catch(() => [] as string[])
  const yaml = names.filter((file) => /\.ya?ml$/.test(file)).sort()
  return Promise.all(yaml.map((name) => fs.readFile(path.join(dir, name), 'utf8').catch(() => '')))
}

/**
 * A project in a subfolder, with nothing to install at the root, is where its
 * workflow says it is. A root that has its own manifest stays the root.
 */
async function withWorkflowWorkdir(
  workspacePath: string,
  configured: SandboxSettings,
  workflows: readonly string[],
): Promise<SandboxSettings> {
  const hasManifest = async (dir: string) =>
    (await Promise.all(PROJECT_MANIFESTS.map((name) => exists(path.join(dir, name))))).some(Boolean)
  if (await hasManifest(workspacePath)) return configured

  for (const text of workflows) {
    for (const match of text.matchAll(/working-directory:\s*["']?([\w./-]+)["']?\s*$/gm)) {
      const workdir = (match[1] ?? '').replace(/^\.\//, '').replace(/\/+$/, '')
      if (!workdir || workdir === '.' || workdir.startsWith('/')) continue
      if (workdir.split('/').includes('..')) continue
      if (await hasManifest(path.join(workspacePath, workdir))) return { ...configured, workdir }
    }
  }
  return configured
}

interface PackageManifest {
  readonly packageManager?: unknown
  readonly engines?: { readonly node?: unknown }
}

async function readManifest(root: string): Promise<PackageManifest> {
  try {
    const value: unknown = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'))
    return value !== null && typeof value === 'object' ? (value as PackageManifest) : {}
  } catch {
    return {}
  }
}

/** Digits only, since it becomes an image tag. What CI uses comes first. */
async function nodeVersion(
  root: string,
  manifest: PackageManifest,
  workflows: readonly string[],
): Promise<string | null> {
  for (const text of workflows) {
    const version = text.match(/node-version:\s*["']?v?(\d+(?:\.\d+){0,2})(?:\.x)?["']?\s*$/m)?.[1]
    if (version) return version
  }
  for (const name of ['.nvmrc', '.node-version']) {
    const text = await fs.readFile(path.join(root, name), 'utf8').catch(() => '')
    const version = text.trim().match(/^v?(\d+(?:\.\d+){0,2})$/)?.[1]
    if (version) return version
  }
  const engine = typeof manifest.engines?.node === 'string' ? manifest.engines.node : ''
  return engine.match(/^\s*(?:>=|\^|~)?\s*v?(\d+)/)?.[1] ?? null
}

type NodeCommands = Pick<SandboxSettings, 'installCommand' | 'testCommand'> & {
  readonly env: Readonly<Record<string, string>>
}

async function nodeCommands(root: string, manifest: PackageManifest): Promise<NodeCommands> {
  const has = (name: string) => exists(path.join(root, name))
  const field = typeof manifest.packageManager === 'string' ? manifest.packageManager : ''
  const declared = /^(npm|pnpm|yarn)@(\d+\.\d+\.\d+)/.exec(field)
  const manager =
    declared?.[1] ??
    ((await has('pnpm-lock.yaml')) ? 'pnpm' : (await has('yarn.lock')) ? 'yarn' : 'npm')
  const version = declared?.[2]
  const toolsOnPath = { PATH: TOOLS_PATH }

  if (manager === 'pnpm') {
    const locked = await has('pnpm-lock.yaml')
    const spec = `pnpm@${version ?? (locked ? await pnpmForLockfile(root) : DEFAULT_PNPM)}`
    return {
      installCommand: `${installTool(spec)} && pnpm install${locked ? ' --frozen-lockfile' : ''}`,
      testCommand: 'pnpm test',
      env: toolsOnPath,
    }
  }

  if (manager === 'yarn') {
    const locked = await has('yarn.lock')
    const rc = await fs.readFile(path.join(root, '.yarnrc.yml'), 'utf8').catch(() => null)
    const berry = rc !== null || Number(version?.split('.')[0] ?? 1) >= 2
    // A checked-in `yarnPath` release is what classic Yarn hands over to.
    const spec =
      berry && !/^yarnPath:/m.test(rc ?? '')
        ? `@yarnpkg/cli-dist@${version ?? DEFAULT_YARN_BERRY}`
        : `yarn@${!berry && version ? version : DEFAULT_YARN_CLASSIC}`
    const frozen = locked ? (berry ? ' --immutable' : ' --frozen-lockfile') : ''
    return {
      installCommand: `${installTool(spec)} && yarn install${frozen}`,
      testCommand: 'yarn test',
      // Plug'n'Play needs the cache at test time, and the cache mount is install-only.
      env: { ...toolsOnPath, ...(berry ? { YARN_NODE_LINKER: 'node-modules' } : {}) },
    }
  }

  // `npm ci` refuses to run without a lockfile. `npm install` would write one into the
  // worktree, and the repair's `git add -A` then put it in the fix as a new file.
  const locked = (await has('package-lock.json')) || (await has('npm-shrinkwrap.json'))
  return {
    installCommand: locked
      ? DEFAULT_NODE_INSTALL
      : 'npm install --no-audit --no-fund --no-package-lock',
    testCommand: DEFAULT_NODE_TEST,
    env: {},
  }
}

async function pnpmForLockfile(root: string): Promise<string> {
  const text = await fs.readFile(path.join(root, 'pnpm-lock.yaml'), 'utf8').catch(() => '')
  const major = Number(text.match(/^lockfileVersion:\s*["']?(\d+)/m)?.[1] ?? 9)
  if (major >= 9) return DEFAULT_PNPM
  return major >= 6 ? '8' : '7'
}

async function nodeSettings(
  root: string,
  configured: SandboxSettings,
  workflows: readonly string[],
): Promise<SandboxSettings> {
  const manifest = await readManifest(root)
  const version =
    configured.image === DEFAULT_SANDBOX_IMAGE ? await nodeVersion(root, manifest, workflows) : null
  const defaults =
    configured.installCommand === DEFAULT_NODE_INSTALL &&
    configured.testCommand === DEFAULT_NODE_TEST
  const detected = defaults ? await nodeCommands(root, manifest) : null
  return {
    ...configured,
    // `-slim` exists for every Node release; a Debian-named tag does not.
    ...(version ? { image: `node:${version}-slim` } : {}),
    ...(detected
      ? { installCommand: detected.installCommand, testCommand: detected.testCommand }
      : {}),
    // What CI itself sets; pnpm and some test runners change behaviour without it.
    env: { ...configured.env, CI: 'true', ...detected?.env },
  }
}
const DEFAULT_PYTHON = '3.12'

async function hasDevExtra(pyprojectPath: string): Promise<boolean> {
  const text = await fs.readFile(pyprojectPath, 'utf8').catch(() => '')
  const section = text.split(/^\[project\.optional-dependencies\]\s*$/m)[1]?.split(/^\[/m)[0]
  return section ? /^\s*dev\s*=/m.test(section) : false
}

/** The version CI sets up, so the sandbox tests on what CI tests on. */
async function pythonVersion(workspacePath: string): Promise<string> {
  const dir = path.join(workspacePath, '.github', 'workflows')
  const names = await fs.readdir(dir).catch(() => [] as string[])
  for (const name of names.filter((file) => /\.ya?ml$/.test(file)).sort()) {
    const text = await fs.readFile(path.join(dir, name), 'utf8').catch(() => '')
    const version = text.match(/python-version:\s*["']?(3\.\d{1,2})["']?\s*$/m)?.[1]
    if (version) return version
  }
  return DEFAULT_PYTHON
}

/**
 * Decides the profile at the first validation, when the candidate is in the worktree,
 * then hands every call to the sandbox built for it.
 */
export function createDetectingSandbox(
  workspacePath: string,
  configured: SandboxSettings,
  create: (settings: SandboxSettings) => DockerSandboxProvider,
  env = process.env,
): DockerSandboxProvider {
  let inner: Promise<DockerSandboxProvider> | null = null
  const sandbox = () =>
    (inner ??= detectSandboxSettings(workspacePath, configured, env).then(create))
  return {
    async runValidation(input): Promise<SandboxOutcome> {
      return (await sandbox()).runValidation(input)
    },
    async quickCheck(input): Promise<SandboxOutcome> {
      const s = await sandbox()
      if (s.quickCheck) return s.quickCheck(input)
      return s.runValidation({ attemptNumber: 1, ...input })
    },
    async prepare(): Promise<void> {
      await (await sandbox()).prepare?.()
    },
    async check(focus): Promise<SandboxOutcome | null> {
      return (await sandbox()).check?.(focus) ?? null
    },
    async reproduce(focus): Promise<SandboxOutcome | null> {
      return (await sandbox()).reproduce?.(focus) ?? null
    },
    async failedChecks() {
      return (await sandbox()).failedChecks?.() ?? NO_FAILED_CHECKS
    },
    // Asked before any candidate exists, so it detects for itself and fixes nothing: the
    // sandbox the validations use is still decided at the first of them.
    async unavailable() {
      const settings = await detectSandboxSettings(workspacePath, configured, env)
      return (await create(settings).unavailable?.()) ?? null
    },
    async dispose() {
      if (inner) await (await inner).dispose()
    },
  }
}
