import { createHash } from 'node:crypto'

/**
 * An install runs code from the repository and its packages, so it cannot have
 * open internet: a postinstall script could post the checkout anywhere, or ask
 * the cloud metadata address for the host's credentials. Install containers sit
 * on a Docker `--internal` network with no route out. The one thing they can
 * reach is this proxy, which also sits on the bridge network and only tunnels
 * to package registries.
 */
export const EGRESS_NETWORK = 'adamant-sandbox-egress'
export const EGRESS_PROXY_NAME = 'adamant-egress-proxy'
export const EGRESS_PROXY_PORT = 3128
/** Pinned apart from the sandbox image, which a deployment may point anywhere. */
export const EGRESS_PROXY_IMAGE = 'node:22-bookworm-slim'
export const EGRESS_LABEL = 'adamant.egress'

export const DEFAULT_REGISTRY_HOSTS = [
  'registry.npmjs.org',
  'registry.yarnpkg.com',
  'pypi.org',
  'files.pythonhosted.org',
  'nodejs.org',
] as const

const HOST_ENTRY = /^[a-z0-9.-]+(:\d+)?$/

/** Plus `ADAMANT_SANDBOX_REGISTRY_HOSTS`, comma separated, for a private registry. */
export function registryHosts(env: NodeJS.ProcessEnv = process.env): string[] {
  const extra = (env.ADAMANT_SANDBOX_REGISTRY_HOSTS ?? '')
    .split(',')
    .map((host) => host.trim().toLowerCase())
    .filter((host) => HOST_ENTRY.test(host))
  return [...new Set([...DEFAULT_REGISTRY_HOSTS, ...extra])]
}

/**
 * Run with `node -e`, so no file has to be mounted: when the worker is itself in
 * a container, bind-mount sources resolve on the host. HTTPS tunnels only, so
 * plain requests are refused. A bare host means port 443.
 */
export const EGRESS_PROXY_SOURCE = `
const net = require('net')
const http = require('http')
const allowed = new Set((process.env.ALLOWED_HOSTS || '').split(',').filter(Boolean))
const permitted = (host, port) => allowed.has(host + ':' + port) || (port === '443' && allowed.has(host))
const server = http.createServer((request, response) => {
  response.writeHead(403)
  response.end('only HTTPS to a package registry\\n')
})
server.on('connect', (request, client, head) => {
  const target = /^([^:\\[\\]]+):(\\d+)$/.exec(request.url || '')
  if (!target || !permitted(target[1].toLowerCase(), target[2])) {
    console.log('denied ' + String(request.url).slice(0, 200))
    client.end('HTTP/1.1 403 Forbidden\\r\\n\\r\\n')
    return
  }
  const upstream = net.connect(Number(target[2]), target[1], () => {
    client.write('HTTP/1.1 200 Connection established\\r\\n\\r\\n')
    if (head.length > 0) upstream.write(head)
    upstream.pipe(client)
    client.pipe(upstream)
  })
  upstream.on('error', () => client.destroy())
  client.on('error', () => upstream.destroy())
})
server.on('clientError', (_error, socket) => socket.destroy())
server.listen(Number(process.env.PROXY_PORT || ${EGRESS_PROXY_PORT}), '0.0.0.0')
`

/** Changes when the rules do, so a proxy started with old rules is replaced. */
export function egressFingerprint(hosts: readonly string[]): string {
  return createHash('sha256')
    .update(EGRESS_PROXY_SOURCE)
    .update(hosts.join(','))
    .digest('hex')
    .slice(0, 16)
}

const PROXY_URL = `http://${EGRESS_PROXY_NAME}:${EGRESS_PROXY_PORT}`

/** Each package manager has its own idea of which variable names a proxy. */
export const EGRESS_PROXY_ENV: Readonly<Record<string, string>> = {
  HTTP_PROXY: PROXY_URL,
  HTTPS_PROXY: PROXY_URL,
  http_proxy: PROXY_URL,
  https_proxy: PROXY_URL,
  npm_config_proxy: PROXY_URL,
  npm_config_https_proxy: PROXY_URL,
  YARN_HTTP_PROXY: PROXY_URL,
  YARN_HTTPS_PROXY: PROXY_URL,
  PIP_PROXY: PROXY_URL,
}
