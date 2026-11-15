/** No database or server imports: the desktop app's main process checks keys with this too. */
const CURSOR_ME_URL = 'https://api.cursor.com/v0/me'

/**
 * Asks Cursor whose key this is. `cursor-agent status` cannot answer that: it reports whatever
 * login the machine has, whatever key it is given.
 */
export async function checkCursorKey(
  key: string,
  fetchImpl: typeof globalThis.fetch = globalThis.fetch,
): Promise<{ readonly valid: boolean; readonly email: string | null }> {
  const response = await fetchImpl(CURSOR_ME_URL, {
    headers: { Authorization: `Basic ${Buffer.from(`${key}:`).toString('base64')}` },
    signal: AbortSignal.timeout(15_000),
  })
  if (response.status === 401 || response.status === 403) return { valid: false, email: null }
  if (!response.ok) throw new Error(`Cursor could not check the key (HTTP ${response.status})`)
  const body = (await response.json().catch(() => null)) as { userEmail?: unknown } | null
  return {
    valid: true,
    email: typeof body?.userEmail === 'string' ? body.userEmail.slice(0, 320) : null,
  }
}
