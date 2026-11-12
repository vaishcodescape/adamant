import { createHash } from 'node:crypto'
import OpenAI from 'openai'
import { type ResponseCreateParamsNonStreaming } from 'openai/resources/responses/responses'
import { type ModelEndpoint } from '../codex-subscription.ts'

/** Usage as the Responses API reports it. All optional: a test double returns none. */
export type OpenAiUsage = {
  input_tokens?: number
  output_tokens?: number
  input_tokens_details?: { cached_tokens?: number }
  output_tokens_details?: { reasoning_tokens?: number }
}

export type OpenAiResponses = {
  create(body: ResponseCreateParamsNonStreaming): Promise<{
    output_text: string
    status?: string
    incomplete_details?: { reason?: string } | null
    error?: { message: string } | null
    usage?: OpenAiUsage | null
  }>
}

/**
 * One client per key for the life of the worker. The SDK client keeps its
 * connections open, so a run's first call does not pay a new TLS handshake
 * and the heals in flight share one pool instead of opening one each.
 */
const clients = new Map<string, OpenAI>()

/** Reused by the legacy one-shot provider and its offline evaluation fixtures. */
export function openAiClient(endpoint: ModelEndpoint | string): OpenAI {
  const resolved: ModelEndpoint = typeof endpoint === 'string' ? { apiKey: endpoint } : endpoint
  const cacheKey = `${resolved.baseURL ?? ''}\n${resolved.apiKey}`
  let client = clients.get(cacheKey)
  if (!client) {
    client = new OpenAI({
      apiKey: resolved.apiKey,
      ...(resolved.baseURL ? { baseURL: resolved.baseURL } : {}),
      ...(resolved.defaultHeaders ? { defaultHeaders: resolved.defaultHeaders } : {}),
    })
    clients.set(cacheKey, client)
  }
  return client
}

export function responsesClient(endpoint: ModelEndpoint): OpenAiResponses {
  const openai = openAiClient(endpoint)
  return {
    async create(body) {
      if (!endpoint.stream) return openai.responses.create(body)
      // The ChatGPT subscription only accepts a streamed response.
      const stream = await openai.responses.create({ ...body, stream: true })
      let outputText = ''
      let status: string | undefined
      let incomplete: { reason?: string } | null | undefined
      let error: { message: string } | null | undefined
      let usage: OpenAiUsage | null | undefined
      for await (const event of stream) {
        if (event.type === 'response.output_text.delta') outputText += event.delta
        if (event.type === 'response.completed' || event.type === 'response.incomplete') {
          status = event.response.status
          incomplete = event.response.incomplete_details
          error = event.response.error
          usage = event.response.usage
          if (!outputText) outputText = event.response.output_text
        }
      }
      return {
        output_text: outputText,
        ...(status ? { status } : {}),
        ...(incomplete ? { incomplete_details: incomplete } : {}),
        ...(error ? { error } : {}),
        ...(usage ? { usage } : {}),
      }
    },
  }
}

/**
 * Routes every call that opens with the same block to the same cache. A
 * digest of that block is stable across the steps and attempts of a run,
 * carries nothing from the run itself, and differs between runs whose
 * prefixes differ anyway.
 */
export function promptCacheKey(shared: string): string {
  return createHash('sha256').update(shared).digest('hex').slice(0, 32)
}
