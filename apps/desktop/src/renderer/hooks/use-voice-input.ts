import { useCallback, useEffect, useRef, useState } from 'react'
import { bridgeMessage, desktopBridge } from '@/lib/api/data-client'
import { encodeWav, mixToMono, VOICE_MAX_SECONDS, VOICE_SAMPLE_RATE } from '@/lib/voice/wav'

export type VoicePhase = 'idle' | 'starting' | 'recording' | 'transcribing'

export interface VoiceInput {
  readonly phase: VoicePhase
  /** When recording began, for the clock; null unless recording. */
  readonly startedAt: number | null
  /** How loud the microphone is right now, 0 to 1, for the level bars. */
  readonly level: number
  readonly start: () => void
  /** Stops recording and transcribes what was said. */
  readonly stop: () => void
  /** Stops recording and throws it away. */
  readonly cancel: () => void
}

interface Session {
  readonly stream: MediaStream
  readonly recorder: MediaRecorder
  readonly context: AudioContext
  readonly chunks: Blob[]
  frame: number
  limit: number
  discard: boolean
}

const MIC_REFUSED =
  "Adamant can't use the microphone. Allow it in your system's privacy settings and try again."

function microphoneError(error: unknown): string {
  if (error instanceof DOMException) {
    if (error.name === 'NotAllowedError' || error.name === 'SecurityError') return MIC_REFUSED
    if (error.name === 'NotFoundError' || error.name === 'OverconstrainedError') {
      return 'No microphone was found. Connect one and try again.'
    }
    if (error.name === 'NotReadableError') {
      return 'The microphone is in use by another app or could not be opened.'
    }
  }
  return 'The microphone could not be started.'
}

/** A recording, decoded and resampled to the 16 kHz mono WAV the transcription takes. */
async function toWav(blob: Blob): Promise<Uint8Array> {
  const decoder = new AudioContext()
  try {
    const decoded = await decoder.decodeAudioData(await blob.arrayBuffer())
    const frames = Math.max(1, Math.ceil(decoded.duration * VOICE_SAMPLE_RATE))
    const offline = new OfflineAudioContext(1, frames, VOICE_SAMPLE_RATE)
    const source = offline.createBufferSource()
    source.buffer = decoded
    source.connect(offline.destination)
    source.start()
    const rendered = await offline.startRendering()
    const channels = Array.from({ length: rendered.numberOfChannels }, (_, index) =>
      rendered.getChannelData(index),
    )
    return encodeWav(mixToMono(channels), VOICE_SAMPLE_RATE)
  } finally {
    void decoder.close()
  }
}

/**
 * Voice input for the composer, the same on every platform: the system is asked for the
 * microphone, it is recorded here until stopped (or for two minutes at most), and main turns the
 * recording into text with OpenRouter. `onTranscript` gets the text; `onError` gets a sentence to
 * show. Unmounting mid-recording stops the microphone and drops the recording.
 */
export function useVoiceInput(callbacks: {
  readonly onTranscript: (text: string) => void
  readonly onError: (message: string) => void
}): VoiceInput {
  const [phase, setPhase] = useState<VoicePhase>('idle')
  const [startedAt, setStartedAt] = useState<number | null>(null)
  const [level, setLevel] = useState(0)
  const session = useRef<Session | null>(null)
  // False once unmounted, so a microphone granted or a transcript returned afterwards is dropped.
  const alive = useRef(true)
  // The latest callbacks, so a recording started under one render reports to the current one.
  const latest = useRef(callbacks)
  useEffect(() => {
    latest.current = callbacks
  })

  const release = useCallback((current: Session): void => {
    cancelAnimationFrame(current.frame)
    window.clearTimeout(current.limit)
    for (const track of current.stream.getTracks()) track.stop()
    // Unmounting releases before the recorder's stop event does, so this can run twice.
    current.context.close().catch(() => undefined)
    if (session.current === current) session.current = null
    setLevel(0)
    setStartedAt(null)
  }, [])

  const finish = useCallback(
    (current: Session): void => {
      release(current)
      if (current.discard) {
        setPhase('idle')
        return
      }
      const bridge = desktopBridge()
      if (bridge === null) {
        setPhase('idle')
        return
      }
      setPhase('transcribing')
      void (async () => {
        try {
          const wav = await toWav(new Blob(current.chunks, { type: current.recorder.mimeType }))
          const text = await bridge.transcribeVoice(wav)
          // Left mid-transcription: the caret now belongs to another prompt, so type nothing.
          if (!alive.current) return
          if (text === '') latest.current.onError("Didn't catch anything. Try again.")
          else latest.current.onTranscript(text)
        } catch (error) {
          if (!alive.current) return
          latest.current.onError(bridgeMessage(error, 'The recording could not be transcribed.'))
        } finally {
          setPhase('idle')
        }
      })()
    },
    [release],
  )

  const start = useCallback((): void => {
    const bridge = desktopBridge()
    if (bridge === null || session.current !== null || phase !== 'idle') return
    setPhase('starting')
    void (async () => {
      let stream: MediaStream
      try {
        if (!(await bridge.requestMicrophone())) throw new DOMException('', 'NotAllowedError')
        stream = await navigator.mediaDevices.getUserMedia({
          audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
        })
      } catch (error) {
        setPhase('idle')
        if (alive.current) latest.current.onError(microphoneError(error))
        return
      }
      // Left while the system was asked: nothing would ever stop this microphone.
      if (!alive.current) {
        for (const track of stream.getTracks()) track.stop()
        return
      }
      const context = new AudioContext()
      // Made after the awaits above, so it can start suspended (the press no longer counts as a
      // gesture by then); suspended, the level bars would read silence.
      void context.resume()
      const analyser = context.createAnalyser()
      analyser.fftSize = 512
      context.createMediaStreamSource(stream).connect(analyser)
      const recorder = new MediaRecorder(stream)
      const current: Session = {
        stream,
        recorder,
        context,
        chunks: [],
        frame: 0,
        limit: 0,
        discard: false,
      }
      session.current = current
      recorder.addEventListener('dataavailable', (event) => {
        if (event.data.size > 0) current.chunks.push(event.data)
      })
      recorder.addEventListener('stop', () => finish(current))

      // The level bars: the signal's loudness, eased so the bars move rather than flicker.
      const samples = new Float32Array(analyser.fftSize)
      let eased = 0
      const tick = (): void => {
        analyser.getFloatTimeDomainData(samples)
        let sum = 0
        for (const sample of samples) sum += sample * sample
        const loudness = Math.min(1, Math.sqrt(sum / samples.length) * 6)
        eased = eased * 0.7 + loudness * 0.3
        setLevel(eased)
        current.frame = requestAnimationFrame(tick)
      }
      current.frame = requestAnimationFrame(tick)
      current.limit = window.setTimeout(() => {
        if (recorder.state === 'recording') recorder.stop()
      }, VOICE_MAX_SECONDS * 1000)

      recorder.start(250)
      setStartedAt(Date.now())
      setPhase('recording')
    })()
  }, [finish, phase])

  const stop = useCallback((): void => {
    const current = session.current
    if (current?.recorder.state === 'recording') current.recorder.stop()
  }, [])

  const cancel = useCallback((): void => {
    const current = session.current
    if (current === null) return
    current.discard = true
    if (current.recorder.state === 'recording') current.recorder.stop()
    else finish(current)
  }, [finish])

  // Leaving the composer mid-recording turns the microphone off and keeps nothing.
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      const current = session.current
      if (current === null) return
      current.discard = true
      if (current.recorder.state === 'recording') current.recorder.stop()
      release(current)
    }
  }, [release])

  return { phase, startedAt, level, start, stop, cancel }
}
