import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  MAX_RECORDING_BYTES,
  readTranscript,
  requireWavRecording,
  transcriptionBody,
  transcriptionFailure,
  TRANSCRIPTION_MODEL,
} from '../../apps/desktop/src/main/voice-transcription.mts'

/** A WAV header followed by `samples` bytes of silence. */
function wav(samples: number): Uint8Array {
  const bytes = new Uint8Array(44 + samples)
  bytes.set(
    [...'RIFF'].map((char) => char.charCodeAt(0)),
    0,
  )
  bytes.set(
    [...'WAVE'].map((char) => char.charCodeAt(0)),
    8,
  )
  return bytes
}

describe('requireWavRecording', () => {
  it('accepts a WAV recording', () => {
    const recording = wav(32_000)
    assert.equal(requireWavRecording(recording), recording)
  })

  it('refuses anything that is not WAV bytes', () => {
    assert.throws(() => requireWavRecording('UklGRg=='), /not audio/)
    assert.throws(() => requireWavRecording(null), /not audio/)
    const notWav = wav(32_000)
    notWav.set([0x7b, 0x22], 0)
    assert.throws(() => requireWavRecording(notWav), /not audio/)
  })

  it('refuses a recording too short to hold speech, or past the size limit', () => {
    assert.throws(() => requireWavRecording(wav(100)), /too short/)
    assert.throws(() => requireWavRecording(wav(MAX_RECORDING_BYTES)), /too long/)
  })

  it('says it in words the renderer may show', () => {
    try {
      requireWavRecording(wav(100))
      assert.fail('expected a refusal')
    } catch (error) {
      assert.equal((error as { name?: unknown }).name, 'PublicError')
    }
  })
})

describe('transcriptionBody', () => {
  it('sends the WAV as base64 to the speech-to-text model', () => {
    const recording = wav(3_200)
    const body = transcriptionBody(recording)
    assert.equal(body.model, TRANSCRIPTION_MODEL)
    assert.equal(body.input_audio.format, 'wav')
    assert.deepEqual(new Uint8Array(Buffer.from(body.input_audio.data, 'base64')), recording)
  })
})

describe('readTranscript', () => {
  it('returns the trimmed text', () => {
    assert.equal(
      readTranscript({ text: '  fix the login test  ', usage: {} }),
      'fix the login test',
    )
    assert.equal(readTranscript({ text: '' }), '')
  })

  it('refuses a reply without text', () => {
    assert.throws(() => readTranscript({ error: 'x' }), /not a transcript/)
    assert.throws(() => readTranscript(null), /not a transcript/)
  })
})

describe('transcriptionFailure', () => {
  it('turns the statuses a user can act on into sentences', () => {
    assert.match(transcriptionFailure(401, null), /API key/)
    assert.match(transcriptionFailure(402, null), /out of credits/)
    assert.match(transcriptionFailure(413, null), /too long/)
    assert.match(transcriptionFailure(429, null), /rate limiting/)
  })

  it("adds OpenRouter's own message as a short single line", () => {
    assert.equal(
      transcriptionFailure(400, { error: { message: 'Unsupported\n  audio   format' } }),
      'Transcription failed (400): Unsupported audio format',
    )
    assert.equal(transcriptionFailure(500, {}), 'Transcription failed (500).')
    const long = transcriptionFailure(400, { error: 'x'.repeat(500) })
    assert.ok(long.length < 200)
  })
})
