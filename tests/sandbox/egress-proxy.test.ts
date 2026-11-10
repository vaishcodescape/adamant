import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import * as fs from 'node:fs/promises'
import * as http from 'node:http'
import * as net from 'node:net'
import * as os from 'node:os'
import * as path from 'node:path'
import { after, before, describe, it } from 'node:test'
import {
  DEFAULT_REGISTRY_HOSTS,
  EGRESS_PROXY_SOURCE,
  egressFingerprint,
  registryHosts,
} from '../../server/sandbox/egress-proxy.ts'
import { DockerSandbox } from '../../server/sandbox/docker-sandbox.ts'
import { REGISTRY_NETWORK } from '../../server/sandbox/types.ts'

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const probe = net.createServer()
    probe.on('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address()
      probe.close(() => resolve(typeof address === 'object' && address ? address.port : 0))
    })
  })

const listening = async (port: number) => {
  for (let tries = 0; tries < 100; tries += 1) {
    const up = await new Promise<boolean>((resolve) => {
      const socket = net.connect(port, '127.0.0.1', () => {
        socket.destroy()
        resolve(true)
      })
      socket.on('error', () => resolve(false))
    })
    if (up) return
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error('proxy did not start')
}

describe('registry proxy', () => {
  let proxy: ChildProcess
  let proxyPort = 0
  let upstream: net.Server
  let upstreamPort = 0

  before(async () => {
    upstream = net.createServer((socket) => socket.end('hello from the registry'))
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
    const address = upstream.address()
    upstreamPort = typeof address === 'object' && address ? address.port : 0

    proxyPort = await freePort()
    proxy = spawn(process.execPath, ['-e', EGRESS_PROXY_SOURCE], {
      env: {
        ...process.env,
        PROXY_PORT: String(proxyPort),
        ALLOWED_HOSTS: `registry.test,127.0.0.1:${upstreamPort}`,
      },
      stdio: 'ignore',
    })
    await listening(proxyPort)
  })

  after(() => {
    proxy.kill()
    upstream.close()
  })

  const connect = (target: string) =>
    new Promise<{ status: number | undefined; body: string }>((resolve, reject) => {
      const request = http.request({
        host: '127.0.0.1',
        port: proxyPort,
        method: 'CONNECT',
        path: target,
      })
      request.on('connect', (response, socket) => {
        let body = ''
        socket.setEncoding('utf8')
        socket.on('data', (chunk: string) => (body += chunk))
        socket.on('end', () => resolve({ status: response.statusCode, body }))
        socket.on('error', () => resolve({ status: response.statusCode, body }))
      })
      request.on('error', reject)
      request.end()
    })

  it('tunnels to an allowed host', async () => {
    const result = await connect(`127.0.0.1:${upstreamPort}`)
    assert.equal(result.status, 200)
    assert.equal(result.body, 'hello from the registry')
  })

  for (const target of [
    'example.com:443',
    'evil.registry.test:443',
    'registry.test.evil.com:443',
    '169.254.169.254:80',
    '169.254.169.254:443',
    'registry.test:80',
    '[::1]:443',
    'no-port-here',
  ]) {
    it(`refuses ${target}`, async () => {
      const result = await connect(target)
      assert.equal(result.status, 403)
    })
  }

  it('refuses plain HTTP, which could carry data to any host', async () => {
    const status = await new Promise<number | undefined>((resolve, reject) => {
      http
        .get({ host: '127.0.0.1', port: proxyPort, path: 'http://registry.test/' }, (response) => {
          response.resume()
          resolve(response.statusCode)
        })
        .on('error', reject)
    })
    assert.equal(status, 403)
  })
})

describe('registry hosts', () => {
  it('adds valid extra hosts and drops anything else', () => {
    const hosts = registryHosts({
      ADAMANT_SANDBOX_REGISTRY_HOSTS:
        ' npm.corp.example ,bad host,https://x.example,npm.corp.example:8443',
    })
    assert.deepEqual(hosts, [
      ...DEFAULT_REGISTRY_HOSTS,
      'npm.corp.example',
      'npm.corp.example:8443',
    ])
  })

  it('changes the fingerprint when the rules change', () => {
    assert.notEqual(egressFingerprint(['a']), egressFingerprint(['a', 'b']))
    assert.equal(egressFingerprint(['a']), egressFingerprint(['a']))
  })
})

const realDocker = process.env.ADAMANT_TEST_DOCKER === '1'

describe('install container on real Docker', { skip: !realDocker }, () => {
  it('cannot reach anything but a package registry', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'adamant-egress-'))
    try {
      await fs.writeFile(
        path.join(dir, 'probe.cjs'),
        `
const net = require('net'), http = require('http')
const direct = (host, port) => new Promise((resolve) => {
  const s = net.connect({ host, port, timeout: 4000 })
  s.on('connect', () => { s.destroy(); resolve('reached') })
  s.on('timeout', () => { s.destroy(); resolve('blocked') })
  s.on('error', () => resolve('blocked'))
})
const tunnel = (target) => new Promise((resolve) => {
  const proxy = new URL(process.env.HTTPS_PROXY)
  const r = http.request({ host: proxy.hostname, port: proxy.port, method: 'CONNECT', path: target })
  r.on('connect', (res, s) => { s.destroy(); resolve(res.statusCode) })
  r.on('error', () => resolve('error'))
  r.end()
})
;(async () => {
  console.log(JSON.stringify({
    directWeb: await direct('1.1.1.1', 443),
    metadata: await direct('169.254.169.254', 80),
    viaProxyWeb: await tunnel('example.com:443'),
    viaProxyMetadata: await tunnel('169.254.169.254:80'),
    viaProxyRegistry: await tunnel('registry.npmjs.org:443'),
  }))
})()
`,
      )
      const result = await new DockerSandbox().run({
        runId: 'egress-test',
        workspacePath: dir,
        command: 'node probe.cjs',
        network: REGISTRY_NETWORK,
        timeoutMs: 60_000,
      })
      assert.equal(result.success, true, result.stderr)
      assert.deepEqual(JSON.parse(result.stdout.trim().split('\n').at(-1) ?? '{}'), {
        directWeb: 'blocked',
        metadata: 'blocked',
        viaProxyWeb: 403,
        viaProxyMetadata: 403,
        viaProxyRegistry: 200,
      })
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })
})
