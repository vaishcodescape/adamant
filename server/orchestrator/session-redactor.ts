import { redactText } from '../shared/redact.ts'

export function redactSessionText(text: string): string {
  return redactText(text).replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*$/, '[redacted]')
}

/** Hold an incomplete token/header so splitting provider deltas cannot bypass masking. */
export class SessionTextRedactor {
  private pending = ''

  push(delta: string, final = false): string {
    this.pending += delta
    if (this.pending.length > 64_000) throw new Error('Unterminated session output exceeds limit')
    let cut = final ? this.pending.length : 0
    if (!final) {
      for (const delimiter of this.pending.matchAll(/[^A-Za-z0-9_.-]+/g))
        cut = (delimiter.index ?? 0) + delimiter[0].length
      // Bearer credentials can start after whitespace, including a newline.
      for (const prefix of this.pending.matchAll(/\bBearer\s*/gi)) {
        const end = (prefix.index ?? 0) + prefix[0].length
        if (end >= cut) cut = Math.min(cut, prefix.index ?? 0)
      }
      let cursor = 0
      for (;;) {
        const header = this.pending.indexOf('-----', cursor)
        if (header === -1 || header >= cut) break
        const tail = this.pending.slice(header)
        const opener = '-----BEGIN '
        if (opener.startsWith(tail)) {
          cut = Math.min(cut, header)
          break
        }
        if (!tail.startsWith(opener)) {
          cursor = header + 5
          continue
        }
        const headerMatch = /^-----BEGIN [A-Z ]*PRIVATE KEY-----/.exec(tail)
        if (!headerMatch) {
          const label = tail.slice(opener.length)
          if (/^[A-Z ]*$/.test(label) || /^[A-Z ]*PRIVATE KEY-{1,4}$/.test(label)) {
            cut = Math.min(cut, header)
            break
          }
          cursor = header + 5
          continue
        }
        const key =
          /^-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/.exec(tail)
        if (!key || header + key[0].length > cut) {
          cut = Math.min(cut, header)
          break
        }
        cursor = header + key[0].length
      }
    }
    const output = redactSessionText(this.pending.slice(0, cut))
    this.pending = this.pending.slice(cut)
    return output
  }
}
