import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  encodeWav,
  mixToMono,
  recordingClock,
  spacedTranscript,
  VOICE_SAMPLE_RATE,
} from '../../../apps/desktop/src/renderer/lib/voice/wav.ts'

describe('encodeWav', () => {
  it('writes a 16-bit PCM mono WAV header and samples', () => {
    const bytes = encodeWav(new Float32Array([0, 1, -1, 0.5, 2, -2]), VOICE_SAMPLE_RATE)
    const view = new DataView(bytes.buffer)
    const text = (start: number) => String.fromCharCode(...bytes.subarray(start, start + 4))
    assert.equal(bytes.length, 44 + 6 * 2)
    assert.equal(text(0), 'RIFF')
    assert.equal(view.getUint32(4, true), 36 + 12)
    assert.equal(text(8), 'WAVE')
    assert.equal(text(12), 'fmt ')
    assert.equal(view.getUint16(20, true), 1) // PCM
    assert.equal(view.getUint16(22, true), 1) // mono
    assert.equal(view.getUint32(24, true), 16_000)
    assert.equal(view.getUint32(28, true), 32_000)
    assert.equal(view.getUint16(34, true), 16)
    assert.equal(text(36), 'data')
    assert.equal(view.getUint32(40, true), 12)
    const samples = Array.from({ length: 6 }, (_, index) => view.getInt16(44 + index * 2, true))
    // Out-of-range samples are clipped to full scale rather than wrapping around.
    assert.deepEqual(samples, [0, 32767, -32768, 16383, 32767, -32768])
  })
})

describe('mixToMono', () => {
  it('averages channels and passes one channel through', () => {
    assert.deepEqual(
      Array.from(mixToMono([new Float32Array([1, 0]), new Float32Array([0, -1])])),
      [0.5, -0.5],
    )
    const single = new Float32Array([0.25])
    assert.equal(mixToMono([single]), single)
    assert.equal(mixToMono([]).length, 0)
  })
})

describe('spacedTranscript', () => {
  it('adds a space only where the words would otherwise run together', () => {
    assert.equal(spacedTranscript('', 'fix the test', ''), 'fix the test')
    assert.equal(spacedTranscript('Please', 'fix the test', ''), ' fix the test')
    assert.equal(spacedTranscript('Please ', 'fix the test', ''), 'fix the test')
    assert.equal(spacedTranscript('Please', 'fix', 'now'), ' fix ')
    assert.equal(spacedTranscript('Please', 'fix', ' now'), ' fix')
    assert.equal(spacedTranscript('x', '   ', 'y'), '')
  })
})

describe('recordingClock', () => {
  it('shows minutes and seconds', () => {
    assert.equal(recordingClock(0), '0:00')
    assert.equal(recordingClock(7.9), '0:07')
    assert.equal(recordingClock(102), '1:42')
    assert.equal(recordingClock(-3), '0:00')
  })
})
