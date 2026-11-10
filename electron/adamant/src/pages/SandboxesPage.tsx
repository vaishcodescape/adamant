import { BoxIcon, ShieldCheckIcon } from '../components/ui/icons'

/**
 * Static facts about the sandbox, copied from the backend so the page cannot
 * drift into marketing numbers. Keep in step with server/sandbox/docker-sandbox.ts
 * (container defaults) and server/agent/patch-policy.ts (what a patch may not do).
 */
const CONTAINER_DEFAULTS: [label: string, value: string][] = [
  ['Image', 'node:22-bookworm-slim (ADAMANT_SANDBOX_IMAGE)'],
  ['CPU', '1 CPU'],
  ['Memory', '1 GiB'],
  ['Processes', 'up to 100'],
  ['Network while testing', 'none'],
  ['User', 'node, non-root, all capabilities dropped'],
  ['/tmp', '64 MiB tmpfs, noexec'],
  ['Command timeout', '60 s'],
]

const PATCH_RULES = [
  'Deleting, skipping or weakening the failing test is refused.',
  'CI workflows, test-runner, lint and registry config are off limits.',
  'Type-check settings in tsconfig may not be loosened.',
  'GitHub installation tokens never enter the sandbox.',
]

export function SandboxesPage() {
  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1 className="page-title">Sandbox</h1>
          <p className="page-sub">
            Where every candidate patch is proven before a pull request opens.
          </p>
        </div>
      </header>

      <div className="overview-grid">
        <section className="panel">
          <h2 className="panel-title">
            <BoxIcon size={16} />
            Container defaults
          </h2>
          <dl className="kv">
            {CONTAINER_DEFAULTS.map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        </section>

        <section className="panel">
          <h2 className="panel-title">
            <ShieldCheckIcon size={16} />
            Patch policy
          </h2>
          <ul className="rules">
            {PATCH_RULES.map((rule) => (
              <li key={rule}>{rule}</li>
            ))}
          </ul>
          <p className="panel-sub">
            Live container status needs an API route that does not exist yet.
          </p>
        </section>
      </div>
    </div>
  )
}
