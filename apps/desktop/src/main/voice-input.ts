import { systemPreferences } from 'electron'
import { codeForStatus, PublicError } from '../../../../packages/contract/src/errors.ts'
import { openRouterKey } from './provider-profiles'
import {
  NO_OPENROUTER_KEY,
  readTranscript,
  requireWavRecording,
  transcriptionBody,
  transcriptionFailure,
  TRANSCRIPTION_URL,
} from './voice-transcription.mjs'

/** Long enough for two minutes of speech on a slow line, short enough that a stuck call ends. */
const TRANSCRIPTION_TIMEOUT_MS = 60_000

/**
 * Asks the system for the microphone before the renderer opens it. macOS shows its own prompt
 * once and remembers the answer; Windows can block apps from the microphone in its privacy
 * settings; Linux has no such gate. False when the user or the system said no.
 */
export async function requestMicrophoneAccess(): Promise<boolean> {
  if (process.platform === 'darwin') {
    if (systemPreferences.getMediaAccessStatus('microphone') === 'granted') return true
    return systemPreferences.askForMediaAccess('microphone')
  }
  if (process.platform === 'win32') {
    return systemPreferences.getMediaAccessStatus('microphone') !== 'denied'
  }
  return true
}

/**
 * Turns a recording from the composer into text with OpenRouter's speech-to-text, on the
 * OpenRouter key from Settings → Providers. The key never leaves the main process; the renderer
 * only ever sees the transcript or a sentence saying what went wrong.
 */
export async function transcribeRecording(recording: unknown): Promise<string> {
  const wav = requireWavRecording(recording)
  const key = await openRouterKey()
  if (key === null) throw new PublicError('invalid', NO_OPENROUTER_KEY)

  let response: Response
  try {
    response = await fetch(TRANSCRIPTION_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        'X-Title': 'Adamant',
      },
      body: JSON.stringify(transcriptionBody(wav)),
      signal: AbortSignal.timeout(TRANSCRIPTION_TIMEOUT_MS),
    })
  } catch (error) {
    const timedOut = error instanceof Error && error.name === 'TimeoutError'
    throw timedOut
      ? new PublicError('timeout', 'Transcription took too long. Try a shorter recording.')
      : new PublicError(
          'unreachable',
          'Could not reach OpenRouter. Check your connection and try again.',
          { cause: error },
        )
  }

  const payload: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    throw new PublicError(
      codeForStatus(response.status),
      transcriptionFailure(response.status, payload),
      { status: response.status },
    )
  }
  return readTranscript(payload)
}
