import { type AdamantApi, type TerminalInfo } from '@adamant/desktop-contract'
import { bridgeMessage } from '@/lib/api/data-client'
import { createReplayGate, type ReplayGate } from '@/lib/terminal/replay-gate'
import { chunkInput, INPUT_CHUNK_LENGTH } from '@/lib/terminal/terminal-input'

/**
 * The live wire between a pane and its shell in main. Keystrokes and output are a stream, not
 * requests, so they do not go through the query cache: this module holds the one listener for
 * output and hands each batch to the panes showing that terminal.
 */

export interface TerminalStreamHandlers {
  /** The terminal as it stood when the stream opened, before any of its output is drawn. */
  readonly onOpen: (terminal: TerminalInfo) => void
  /** Output to draw. Call `done` once it has been parsed, drawn or not. */
  readonly draw: (data: string, done: () => void) => void
  /** Everything printed before the stream opened has been drawn. */
  readonly onReplayed: () => void
  /** The stream could not open. The message is safe to show. */
  readonly onError: (message: string) => void
}

export interface TerminalStream {
  /** Keystrokes and pasted text for the shell. */
  input(data: string): void
  resize(cols: number, rows: number): void
  close(): void
}

const gates = new Map<string, Set<ReplayGate>>()
let stopListening: (() => void) | null = null

function listen(bridge: AdamantApi): void {
  if (stopListening !== null) return
  stopListening = bridge.onTerminalData((event) => {
    const open = gates.get(event.terminalId)
    if (open === undefined) return
    // Main holds a shell back while the window is behind, so each batch is confirmed once: when
    // the first pane showing the terminal has parsed it.
    let confirmed = false
    const done = (): void => {
      if (confirmed) return
      confirmed = true
      bridge.ackTerminalData(event.terminalId, event.data.length)
    }
    for (const gate of open) gate.live(event.offset, event.data, done)
  })
}

/**
 * Starts drawing a terminal: asks main for what it has printed so far, then follows its output.
 * Main keeps sending until the last pane showing the terminal closes its stream.
 */
export function openTerminalStream(
  bridge: AdamantApi,
  terminalId: string,
  handlers: TerminalStreamHandlers,
): TerminalStream {
  let closed = false
  const gate = createReplayGate((data, done) => {
    if (closed) done()
    else handlers.draw(data, done)
  })
  const open = gates.get(terminalId) ?? new Set<ReplayGate>()
  open.add(gate)
  gates.set(terminalId, open)
  listen(bridge)

  bridge.attachTerminal(terminalId).then(
    (snapshot) => {
      if (closed) return
      handlers.onOpen(snapshot.terminal)
      gate.snapshot(snapshot.data, snapshot.endOffset, () => {
        if (!closed) handlers.onReplayed()
      })
    },
    (error: unknown) => {
      if (!closed) handlers.onError(bridgeMessage(error, 'The terminal could not be opened.'))
    },
  )

  return {
    input(data) {
      if (closed) return
      for (const chunk of chunkInput(data, INPUT_CHUNK_LENGTH)) {
        bridge.writeTerminal(terminalId, chunk)
      }
    },
    resize(cols, rows) {
      if (!closed) bridge.resizeTerminal(terminalId, cols, rows)
    },
    close() {
      if (closed) return
      closed = true
      open.delete(gate)
      if (open.size > 0) return
      if (gates.get(terminalId) === open) gates.delete(terminalId)
      bridge.detachTerminal(terminalId)
      if (gates.size === 0 && stopListening !== null) {
        stopListening()
        stopListening = null
      }
    },
  }
}
