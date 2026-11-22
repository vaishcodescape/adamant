// Pure pieces of voice input: checking the recording the renderer sends, the request that turns
// it into text, and what to tell the user when that fails. Nothing here touches Electron or the
// network, so it is tested as it is.
import { PublicError } from '../../../../packages/contract/src/errors.ts'

export const TRANSCRIPTION_URL = 'https://openrouter.ai/api/v1/audio/transcriptions'

/** OpenRouter's speech-to-text model; Whisper takes any language and needs none named. */
export const TRANSCRIPTION_MODEL = 'openai/whisper-large-v3'

/**
 * The longest recording accepted, in bytes: the renderer records 16 kHz mono 16-bit WAV
 * (32 KB a second) and stops at two minutes, which is under 4 MB. Anything far past that did not
 * come from the composer's recorder.
 */
export const MAX_RECORDING_BYTES = 8 * 1024 * 1024

/** A WAV shorter than this holds no speech worth a request: a header and a few milliseconds. */
const MIN_RECORDING_BYTES = 44 + 3200

const NOT_A_TRANSCRIPT = 'OpenRouter sent back something that was not a transcript.'

export const NO_OPENROUTER_KEY =
  'Voice input needs an OpenRouter API key. Add one in Settings → Providers.'

/**
 * The renderer is untrusted: only a WAV file of a sane size is sent on, so the IPC cannot be used
 * to post arbitrary bytes to OpenRouter on the user's key.
 */
export function requireWavRecording(value: unknown): Uint8Array {
  if (!(value instanceof Uint8Array))
    throw new PublicError('invalid', 'The recording was not audio.')
  if (value.byteLength > MAX_RECORDING_BYTES) {
    throw new PublicError('invalid', 'The recording is too long. Keep it under two minutes.')
  }
  if (value.byteLength < MIN_RECORDING_BYTES)
    throw new PublicError('invalid', 'The recording was too short.')
  const ascii = (start: number): string => String.fromCharCode(...value.subarray(start, start + 4))
  if (ascii(0) !== 'RIFF' || ascii(8) !== 'WAVE')
    throw new PublicError('invalid', 'The recording was not audio.')
  return value
}

export function transcriptionBody(wav: Uint8Array): {
  readonly model: string
  readonly input_audio: { readonly data: string; readonly format: 'wav' }
} {
  return {
    model: TRANSCRIPTION_MODEL,
    input_audio: { data: Buffer.from(wav).toString('base64'), format: 'wav' },
  }
}

/** The transcript from a 200 response, trimmed; empty when nothing was said. */
export function readTranscript(payload: unknown): string {
  if (typeof payload !== 'object' || payload === null) {
    throw new PublicError('bad_response', NOT_A_TRANSCRIPT)
  }
  const text = (payload as { readonly text?: unknown }).text
  if (typeof text !== 'string') throw new PublicError('bad_response', NOT_A_TRANSCRIPT)
  return text.trim()
}

/**
 * A sentence for the toast when OpenRouter refuses. The status decides it; OpenRouter's own
 * message is added only as a short, single-line hint, never echoed whole.
 */
export function transcriptionFailure(status: number, payload: unknown): string {
  switch (status) {
    case 401:
    case 403:
      return 'OpenRouter did not accept the API key. Check it in Settings → Providers.'
    case 402:
      return 'Your OpenRouter account is out of credits.'
    case 413:
      return 'The recording is too long. Keep it under two minutes.'
    case 429:
      return 'OpenRouter is rate limiting requests. Try again in a moment.'
    default: {
      const detail = errorMessage(payload)
      return detail === null
        ? `Transcription failed (${String(status)}).`
        : `Transcription failed (${String(status)}): ${detail}`
    }
  }
}

function errorMessage(payload: unknown): string | null {
  if (typeof payload !== 'object' || payload === null) return null
  const error = (payload as { readonly error?: unknown }).error
  const message =
    typeof error === 'string'
      ? error
      : typeof error === 'object' && error !== null
        ? (error as { readonly message?: unknown }).message
        : undefined
  if (typeof message !== 'string') return null
  const line = message.replace(/\s+/g, ' ').trim()
  if (line === '') return null
  return line.length > 140 ? `${line.slice(0, 139)}…` : line
}
