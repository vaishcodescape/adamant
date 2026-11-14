/**
 * The path a terminal's output takes from the PTY to the window: batched so a noisy command
 * cannot flood IPC, kept (up to a bound) so a pane that opens later can replay it, and paced so
 * a program that prints faster than the window draws is held back instead of piling up.
 * Pure: time and the PTY are handed in.
 */

/** At most one message per terminal in this many milliseconds. */
export const OUTPUT_BATCH_INTERVAL_MS = 8
/** Characters of output main keeps per terminal for replay. */
export const SCROLLBACK_MAX_LENGTH = 1_000_000
/** Characters sent but not yet drawn at which the shell is paused, and at which it resumes. */
export const FLOW_HIGH_WATER = 200_000
export const FLOW_LOW_WATER = 20_000

/** The timer functions batching needs, so it can be tested against a clock that is not real. */
export interface BatchClock {
  now(): number
  setTimer(callback: () => void, delayMs: number): unknown
  clearTimer(handle: unknown): void
}

export interface OutputBatcher {
  /** Queues output that starts at `offset` in everything the terminal has printed. */
  push(chunk: string, offset: number): void
  /** Sends what is waiting now, for a moment that cannot wait for the timer (an exit). */
  flush(): void
  /** Drops what is waiting and stops the timer. */
  dispose(): void
}

/**
 * Joins output into one message per interval. The first chunk after a quiet spell goes at once,
 * so a keystroke's echo is not delayed; whatever follows inside the interval rides together.
 */
export function createOutputBatcher(options: {
  intervalMs: number
  clock: BatchClock
  send: (data: string, offset: number) => void
}): OutputBatcher {
  const { intervalMs, clock, send } = options
  let waiting: string[] = []
  let waitingOffset = 0
  let lastSentAt = Number.NEGATIVE_INFINITY
  let timer: unknown = null

  const stopTimer = (): void => {
    if (timer === null) return
    clock.clearTimer(timer)
    timer = null
  }

  const emit = (): void => {
    timer = null
    if (waiting.length === 0) return
    const data = waiting.join('')
    waiting = []
    lastSentAt = clock.now()
    send(data, waitingOffset)
  }

  return {
    push(chunk, offset) {
      if (chunk.length === 0) return
      if (waiting.length === 0) waitingOffset = offset
      waiting.push(chunk)
      if (timer !== null) return
      const wait = lastSentAt + intervalMs - clock.now()
      if (wait <= 0) emit()
      else timer = clock.setTimer(emit, wait)
    },
    flush() {
      stopTimer()
      emit()
    },
    dispose() {
      stopTimer()
      waiting = []
    },
  }
}

export interface Scrollback {
  /** How much the terminal has printed in all, which is where its next output starts. */
  readonly endOffset: number
  append(chunk: string): void
  /** What is still held, oldest first: never more than the bound, ending at `endOffset`. */
  read(): string
  clear(): void
}

// A replay that starts in the middle of a line or an escape sequence draws garbage at the top,
// so a trimmed buffer starts after its first line break when one is this close.
const LINE_BREAK_SEARCH = 4096
// Pieces are joined once this many have gathered, so a long run of keystroke-sized chunks does
// not become a long array.
const MAX_PIECES = 512

const isLowSurrogate = (code: number): boolean => code >= 0xdc00 && code <= 0xdfff

export function createScrollback(maxLength: number): Scrollback {
  let pieces: string[] = []
  let held = 0
  let end = 0
  let trimmed = false

  // Lets the buffer overshoot by a quarter between trims, so trimming is not done per chunk.
  const slack = Math.ceil(maxLength / 4)

  const compact = (): string => {
    let text = pieces.length === 1 ? (pieces[0] ?? '') : pieces.join('')
    if (text.length > maxLength) {
      text = text.slice(text.length - maxLength)
      trimmed = true
    }
    pieces = text.length > 0 ? [text] : []
    held = text.length
    return text
  }

  return {
    get endOffset() {
      return end
    },
    append(chunk) {
      if (chunk.length === 0) return
      pieces.push(chunk)
      held += chunk.length
      end += chunk.length
      if (held > maxLength + slack || pieces.length > MAX_PIECES) compact()
    },
    read() {
      const text = compact()
      if (!trimmed) return text
      const lineBreak = text.slice(0, LINE_BREAK_SEARCH).indexOf('\n')
      if (lineBreak !== -1) return text.slice(lineBreak + 1)
      // The cut can also land between the two halves of one character.
      return isLowSurrogate(text.charCodeAt(0)) ? text.slice(1) : text
    },
    clear() {
      pieces = []
      held = 0
      trimmed = false
    },
  }
}

export interface FlowControl {
  /** Output handed to the window. */
  sent(length: number): void
  /** Output the window says it has drawn. */
  acked(length: number): void
  /** Nothing is drawing any more: forget what is outstanding and let the shell run. */
  reset(): void
}

/**
 * Pauses the PTY while the window is more than `highWater` characters behind and resumes it
 * below `lowWater`. A paused PTY is not read, so the program blocks on its own output the way
 * it would in any terminal that cannot keep up.
 */
export function createFlowControl(options: {
  highWater: number
  lowWater: number
  pause: () => void
  resume: () => void
}): FlowControl {
  let outstanding = 0
  let paused = false

  const resumeIfPaused = (): void => {
    if (!paused) return
    paused = false
    options.resume()
  }

  return {
    sent(length) {
      outstanding += length
      if (paused || outstanding <= options.highWater) return
      paused = true
      options.pause()
    },
    acked(length) {
      // A window can only confirm what it was sent; anything else is not allowed to go negative.
      outstanding = Math.max(0, outstanding - Math.max(0, length))
      if (outstanding < options.lowWater) resumeIfPaused()
    },
    reset() {
      outstanding = 0
      resumeIfPaused()
    },
  }
}
