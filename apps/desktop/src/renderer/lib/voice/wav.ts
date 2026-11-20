// No React and no DOM: the recording's encoding and where its text goes, tested as they are.

/** What voice input sends: 16 kHz mono, the rate speech-to-text models work at. */
export const VOICE_SAMPLE_RATE = 16_000

/** The longest recording, after which it stops by itself and is transcribed. */
export const VOICE_MAX_SECONDS = 120

/** Averages the channels of a recording into one, sample by sample. */
export function mixToMono(channels: ReadonlyArray<Float32Array>): Float32Array {
  const first = channels[0]
  if (first === undefined) return new Float32Array(0)
  if (channels.length === 1) return first
  const mono = new Float32Array(first.length)
  for (const channel of channels) {
    for (let index = 0; index < mono.length; index += 1) {
      mono[index] = (mono[index] ?? 0) + (channel[index] ?? 0) / channels.length
    }
  }
  return mono
}

/** A 16-bit PCM mono WAV file of `samples` (each in -1..1, clipped outside it). */
export function encodeWav(samples: Float32Array, sampleRate: number): Uint8Array {
  const bytes = new Uint8Array(44 + samples.length * 2)
  const view = new DataView(bytes.buffer)
  const ascii = (offset: number, text: string): void => {
    for (let index = 0; index < text.length; index += 1) {
      view.setUint8(offset + index, text.charCodeAt(index))
    }
  }
  ascii(0, 'RIFF')
  view.setUint32(4, 36 + samples.length * 2, true)
  ascii(8, 'WAVE')
  ascii(12, 'fmt ')
  view.setUint32(16, 16, true) // fmt chunk size
  view.setUint16(20, 1, true) // PCM
  view.setUint16(22, 1, true) // mono
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true) // byte rate
  view.setUint16(32, 2, true) // block align
  view.setUint16(34, 16, true) // bits per sample
  ascii(36, 'data')
  view.setUint32(40, samples.length * 2, true)
  for (let index = 0; index < samples.length; index += 1) {
    const sample = Math.max(-1, Math.min(1, samples[index] ?? 0))
    view.setInt16(44 + index * 2, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true)
  }
  return bytes
}

/**
 * The transcript as it should be typed at the caret: a space before it unless the caret already
 * follows one (or starts the prompt), and one after it when more text follows.
 */
export function spacedTranscript(before: string, transcript: string, after: string): string {
  const text = transcript.trim()
  if (text === '') return ''
  const lead = before === '' || /\s$/.test(before) ? '' : ' '
  const trail = after === '' || /^\s/.test(after) ? '' : ' '
  return `${lead}${text}${trail}`
}

/** "0:07", "1:42": how long the recording has run. */
export function recordingClock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds))
  return `${String(Math.floor(whole / 60))}:${String(whole % 60).padStart(2, '0')}`
}
