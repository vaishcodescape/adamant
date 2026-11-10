/**
 * Secret masking shared by the agent, the worker and the API. It lives outside
 * server/agent because server/api must not import the agent, and the API
 * redacts again what it reads back (patch diffs, PR bodies).
 */
const SECRET_VALUE_SHAPES: readonly RegExp[] = [
  /\bgh[pousr]_[A-Za-z0-9]{16,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  // Project and Anthropic keys (`sk-proj-…`, `sk-ant-…`) carry `_`; without it
  // the match stopped at the first one and printed the rest of the key.
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /\bBearer\s+[A-Za-z0-9._-]{12,}/gi,
]

export const REDACTED = '[redacted]'

/**
 * Masks secret-shaped values anywhere in free text (logs, model output, PR
 * bodies). A secret spanning lines keeps its line count, so a `file:line`
 * read off the redacted text still points at the right line.
 */
export function redactText(value: string): string {
  return SECRET_VALUE_SHAPES.reduce(
    (text, shape) => text.replace(shape, (match) => REDACTED + match.replace(/[^\n]/g, '')),
    value,
  )
}
