/**
 * Loopback control plane so the Vercel web UI can drive local Adamant features
 * (worktrees, provider detection, agent prompts) when this desktop app is running.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { randomBytes } from 'node:crypto'
import { accessSync, constants as fsConstants } from 'node:fs'
import { homedir } from 'node:os'
import type { AddressInfo } from 'node:net'
import { BrowserWindow } from 'electron'
import { PROVIDER_IDS } from '@adamant/desktop-contract'
import { cancelAgentPrompt, getAgentPrompt, startAgentPrompt } from './agent-prompts'
import { type LocalHostClient } from './local-host-client'
import { detectProviders, providerSearchDirs } from './providers-detect.mjs'
import {
  addWorkspace,
  createWorktree,
  listWorkspaces,
  listWorktrees,
  removeWorkspace,
  removeWorktree,
  revealPath,
} from './workspaces'

/** Ports the web client probes, in order. */
export const WEB_HOST_PORTS = [47821, 47822, 47823, 47824, 47825] as const

const DEFAULT_WEB_ORIGINS = [
  'https://adamant-alpha.vercel.app',
  'http://localhost:5273',
  'http://127.0.0.1:5273',
]

function webOrigins(): ReadonlySet<string> {
  const extra = (process.env.ADAMANT_WEB_ORIGINS ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
  return new Set([...DEFAULT_WEB_ORIGINS, ...extra])
}

function same(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

function isExecutable(path: string): boolean {
  try {
    accessSync(path, fsConstants.X_OK)
    return true
  } catch {
    return false
  }
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    request.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > 2 * 1024 * 1024) {
        reject(new Error('body too large'))
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    request.on('error', reject)
  })
}

function reply(response: ServerResponse, status: number, body?: object): void {
  if (body === undefined) {
    response.writeHead(status).end()
    return
  }
  response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body))
}

function cors(response: ServerResponse, origin: string | undefined): void {
  if (origin && webOrigins().has(origin)) {
    response.setHeader('Access-Control-Allow-Origin', origin)
    response.setHeader('Vary', 'Origin')
    response.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, Accept')
    response.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  }
}

type RpcHandler = (...args: unknown[]) => Promise<unknown> | unknown

function buildHandlers(host: Pick<LocalHostClient, 'request'>): Record<string, RpcHandler> {
  return {
    listWorkspaces: () => listWorkspaces(),
    addWorkspace: () => addWorkspace(BrowserWindow.getFocusedWindow()),
    removeWorkspace: (path) => {
      removeWorkspace(String(path))
    },
    listWorktrees: () => listWorktrees(),
    createWorktree: (request) => createWorktree(request as never),
    removeWorktree: (path) => removeWorktree(String(path)),
    revealPath: (path) => revealPath(String(path)),
    detectProviders: () =>
      detectProviders(
        PROVIDER_IDS,
        providerSearchDirs(process.env, homedir(), process.platform),
        process.platform,
        isExecutable,
      ),
    startAgentPrompt: (request) => startAgentPrompt(host, request),
    getAgentPrompt: (folderPath, messageId) =>
      getAgentPrompt(
        host,
        String(folderPath),
        messageId === undefined || messageId === null ? undefined : String(messageId),
      ),
    cancelAgentPrompt: (folderPath, messageId) =>
      cancelAgentPrompt(host, String(folderPath), String(messageId)),
  }
}

export interface WebHostBridge {
  readonly port: number
  close(): Promise<void>
}

/**
 * Starts the loopback host. Pairing is allowed for allowlisted web Origins while the app runs;
 * the Bearer token is minted per process.
 */
export async function startWebHostBridge(
  host: Pick<LocalHostClient, 'request'>,
): Promise<WebHostBridge | null> {
  const token = randomBytes(32).toString('base64url')
  const handlers = buildHandlers(host)
  const origins = webOrigins()

  const server = createServer((request, response) => {
    void (async () => {
      const origin = request.headers.origin
      cors(response, origin)

      if (request.method === 'OPTIONS') {
        reply(response, 204)
        return
      }

      if (origin !== undefined && !origins.has(origin)) {
        reply(response, 403, { error: 'Origin is not allowed.' })
        return
      }

      const reqHost = request.headers.host ?? ''
      if (!reqHost.startsWith('127.0.0.1:') && !reqHost.startsWith('localhost:')) {
        reply(response, 403)
        return
      }

      const url = new URL(request.url ?? '/', 'http://127.0.0.1')
      if (url.pathname === '/pair' && request.method === 'GET') {
        if (origin === undefined || !origins.has(origin)) {
          reply(response, 403, { error: 'Pairing requires an allowed web origin.' })
          return
        }
        reply(response, 200, { token, port: (server.address() as AddressInfo).port })
        return
      }

      const bearer = /^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1] ?? ''
      if (!same(bearer, token)) {
        reply(response, 401, { error: 'Unauthorized.' })
        return
      }

      if (url.pathname === '/health' && request.method === 'GET') {
        reply(response, 200, { ok: true })
        return
      }

      if (url.pathname === '/rpc' && request.method === 'POST') {
        let message: unknown
        try {
          message = JSON.parse(await readBody(request))
        } catch {
          reply(response, 400, { error: 'Invalid JSON.' })
          return
        }
        const method =
          typeof message === 'object' &&
          message !== null &&
          typeof (message as { method?: unknown }).method === 'string'
            ? (message as { method: string }).method
            : null
        const args =
          typeof message === 'object' &&
          message !== null &&
          Array.isArray((message as { args?: unknown }).args)
            ? ((message as { args: unknown[] }).args as unknown[])
            : []
        if (method === null) {
          reply(response, 400, { error: 'Missing method.' })
          return
        }
        const handler = handlers[method]
        if (handler === undefined) {
          reply(response, 404, {
            error:
              method.startsWith('listTerminal') || method.includes('Terminal')
                ? 'Terminals need the Adamant desktop window.'
                : `Unknown method: ${method}`,
          })
          return
        }
        try {
          const result = await handler(...args)
          reply(response, 200, { result: result ?? null })
        } catch (error) {
          reply(response, 500, {
            error: error instanceof Error ? error.message : 'Local host method failed.',
          })
        }
        return
      }

      reply(response, 404)
    })().catch(() => {
      if (!response.headersSent) reply(response, 500)
      else response.end()
    })
  })

  for (const port of WEB_HOST_PORTS) {
    try {
      await new Promise<void>((resolve, reject) => {
        const onError = (error: Error) => {
          server.off('listening', onListening)
          reject(error)
        }
        const onListening = () => {
          server.off('error', onError)
          resolve()
        }
        server.once('error', onError)
        server.once('listening', onListening)
        server.listen(port, '127.0.0.1')
      })
      return {
        port,
        close: () =>
          new Promise((resolve) => {
            server.close(() => resolve())
            server.closeAllConnections()
          }),
      }
    } catch {
      // Port in use; try the next.
    }
  }

  return null
}
