const TRACING_SWITCHES = [
  'LANGSMITH_TRACING',
  'LANGSMITH_TRACING_V2',
  'LANGCHAIN_TRACING',
  'LANGCHAIN_TRACING_V2',
  'LANGSMITH_OTEL_ENABLED',
] as const

/**
 * Graph state holds customer logs, source and patches. LangChain turns a tracer
 * on from these variables for every graph and model call, and a per-call
 * `tracingEnabled: false` does not outrank them, so they are forced off for
 * the whole process.
 */
export function forbidRemoteTracing(env: NodeJS.ProcessEnv = process.env): void {
  for (const name of TRACING_SWITCHES) env[name] = 'false'
}
