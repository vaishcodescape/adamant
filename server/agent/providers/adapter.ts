import { type BaseChatModel } from '@langchain/core/language_models/chat_models'
import { type HealEffort, type HealModelOption, type HealProvider } from '@adamant/contract'
import {
  type CliInvocation,
  type CliInvocationInput,
  type CliOutcome,
  type CliReply,
  type CliRunner,
} from './cli.ts'
import { type EventReader } from './cli-events.ts'
import { type CliUsage } from './usage-ledger.ts'

/**
 * Everything Adamant knows about one coding agent, in one place: how its CLI is run headless and
 * read back, how it is signed in, which models it offers, and its model API when it has one.
 * The harnesses (heal repair, workspace tasks, the provider catalog) are written once against
 * this; `registry.ts` holds one adapter per provider id, so a provider added to the contract is
 * a type error until its adapter exists.
 */
export interface ProviderAdapter {
  readonly id: HealProvider
  readonly cli: CliAdapter
  /** Its model API, for the worker's own agent loop. Null: it runs through its CLI only. */
  readonly api: ApiAdapter | null
  /** What reaching it through its CLI is called, and what to do when the CLI is not there. */
  readonly cliAccess: { readonly via: string; readonly missing: string }
  /** The models a heal may choose, from what this machine knows. Never throws. */
  models(context: ModelContext): Promise<HealModelOption[]>
}

export interface CliAdapter {
  /** Where the CLI keeps its login, which it needs and nothing else does. */
  readonly loginEnv: readonly string[]
  /** How to tell someone to sign this CLI in, for when it says it is not. */
  readonly signIn: string
  /**
   * A credential the CLI must be handed. Without it the provider does not run here, whatever the
   * CLI happens to be signed in to on this machine.
   */
  readonly requiredEnv?: string
  /**
   * The headless command for one turn. None may run a shell outside a sandbox, and each is checked
   * against the CLI's own `--help`.
   */
  invocation(input: CliInvocationInput): CliInvocation
  /** Reads the CLI's final message, or the error it ended on. */
  readReply(outcome: CliOutcome, lastMessage: string | null): CliReply
  /** Its streamed events, one parsed JSON line at a time. */
  readonly readEvent: EventReader
  /** The tokens a run spent, from the streamed event that reports them; null for any other. */
  readUsage?(event: Record<string, unknown>): CliUsage | null
  /** Files the CLI reads from the checkout while it runs. They are removed before the diff is taken. */
  checkoutFiles?(
    input: Pick<CliInvocationInput, 'commandTools' | 'fullAccess' | 'mcpServers'>,
  ): readonly { readonly path: string; readonly content: string }[]
}

export type ModelEndpoint = {
  apiKey: string
  baseURL?: string
  defaultHeaders?: Record<string, string>
  model?: string
  /** Neon gateway speaks chat completions. Codex and OpenAI speak the Responses API. */
  responses?: boolean
  /** The ChatGPT subscription backend rejects a response that is not streamed. */
  stream?: boolean
  /** A Claude setup token is a bearer credential, not an `x-api-key`. */
  bearer?: boolean
}

export interface ChatModelOptions {
  /** A caller-supplied key (tests) instead of whatever this machine has. */
  readonly apiKey?: string | undefined
  readonly model?: string | undefined
  readonly effort?: HealEffort | undefined
  /**
   * The agent's system prompt. Some endpoints take it as a top-level field, and it keys the
   * prompt cache, so a client is shared only by agents that start from the same text.
   */
  readonly instructions: string
}

export interface ApiAdapter {
  /** What the API would be reached with, safe to show, or null when it cannot be reached. */
  via(env: NodeJS.ProcessEnv): string | null
  /** The endpoint to call. A caller-supplied key wins; throws, saying what is missing, when none. */
  endpoint(explicit: string | undefined, env: NodeJS.ProcessEnv): ModelEndpoint
  /** The model a run asks for, for the audit trail as much as for the client. */
  modelId(model: string | undefined, env: NodeJS.ProcessEnv): string
  /**
   * The chat model for the worker's agent loop. Loaded on first use, so a process that only lists
   * providers or runs CLIs never pays for the model SDKs.
   */
  chatModel(options: ChatModelOptions, env: NodeJS.ProcessEnv): Promise<BaseChatModel>
}

export interface ModelContext {
  readonly env: NodeJS.ProcessEnv
  /** The provider's CLI on this machine, when there is one. */
  readonly binary: string | null
  readonly runner: CliRunner
}
