/** Draws output and calls `done` once it has been parsed. */
export type DrawOutput = (data: string, done: () => void) => void

export interface ReplayGate {
  /** A batch of live output that starts at `offset` in everything the terminal has printed. */
  live(offset: number, data: string, done: () => void): void
  /** What the terminal had printed up to `endOffset` when the pane asked. */
  snapshot(data: string, endOffset: number, done: () => void): void
}

/**
 * Joins a terminal's snapshot to its live stream. The two travel separately, so live output can
 * arrive before the snapshot it follows, or repeat what the snapshot already holds. Live output
 * waits until the snapshot is drawn, and anything the snapshot covered is dropped, so the pane
 * shows every character once and in order. `done` is called for every batch, drawn or not: it
 * is what tells main the window has caught up.
 */
export function createReplayGate(draw: DrawOutput): ReplayGate {
  // How far into the terminal's output the pane has drawn; null until the snapshot is in.
  let drawnTo: number | null = null
  const waiting: Array<{ offset: number; data: string; done: () => void }> = []

  const pass = (offset: number, data: string, done: () => void, from: number): number => {
    const end = offset + data.length
    if (end <= from) {
      done()
      return from
    }
    draw(offset < from ? data.slice(from - offset) : data, done)
    return end
  }

  return {
    live(offset, data, done) {
      if (drawnTo === null) {
        waiting.push({ offset, data, done })
        return
      }
      drawnTo = pass(offset, data, done, drawnTo)
    },
    snapshot(data, endOffset, done) {
      draw(data, done)
      let from = endOffset
      for (const batch of waiting.splice(0)) {
        from = pass(batch.offset, batch.data, batch.done, from)
      }
      drawnTo = from
    },
  }
}
