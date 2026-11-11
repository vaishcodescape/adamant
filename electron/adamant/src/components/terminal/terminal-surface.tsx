import '@xterm/xterm/css/xterm.css'
import '@/components/terminal/terminal-pane.css'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { Terminal } from '@xterm/xterm'
import { TerminalNotice } from '@/components/terminal/terminal-notice'
import { Button } from '@/components/ui/button'
import { useEffectiveTerminalFont } from '@/hooks/settings/use-effective-terminal-font'
import { desktopBridge } from '@/lib/api/data-client'
import { isMac, isWindows } from '@/lib/keybindings/platform'
import { registerTerminalFocus } from '@/lib/terminal/terminal-focus'
import { terminalKeyAction, type TerminalKeyContext } from '@/lib/terminal/terminal-keys'
import { openTerminalLink } from '@/lib/terminal/terminal-links'
import { openTerminalStream, type TerminalStream } from '@/lib/terminal/terminal-stream'
import { useTerminalTheme, type ITheme } from '@/lib/terminal-theme'
import { inactiveCursorStyleFor, useSettingsStore } from '@/stores/settings/settings-store'

// A drag across a splitter resizes the box many times a second. The grid follows once the box
// has been still this long, so the shell redraws its prompt once and not at every step.
const RESIZE_DEBOUNCE_MS = 50
// Below this, in either direction, the box is hidden or mid-layout, not a terminal. Measuring
// it would shrink the shell to a couple of cells and leave it there until the next resize.
const MIN_FIT_PX = 48
const SCROLLBACK_LINES = 5000
// How much output is queued for a window nobody can see before the rest is left for a redraw.
const HIDDEN_BACKLOG_LIMIT = 8_000_000
// A full reset, written ahead of a redraw so it starts from a clean screen.
const RESET_SEQUENCE = '\x1bc'

const PLATFORM: TerminalKeyContext['platform'] = isMac() ? 'mac' : isWindows() ? 'windows' : 'linux'

/**
 * The app's terminal colours as this xterm takes them. Giving the scrollbar a width also turns
 * on xterm's overview ruler, which strokes a line down its own left edge; this xterm does not
 * read the keyword `transparent` and would draw that line in white, so it is spelled as a
 * colour it can parse.
 */
function xtermTheme(theme: ITheme): ITheme {
  return { ...theme, overviewRulerBorder: 'rgba(0, 0, 0, 0)' }
}

/**
 * Runs the terminal's key rules for one key event. Returns whether xterm should go on to
 * encode the key for the shell.
 */
function handleKey(term: Terminal, event: KeyboardEvent): boolean {
  const action = terminalKeyAction(event, {
    platform: PLATFORM,
    hasSelection: term.hasSelection(),
    alternateScreen: term.buffer.active.type === 'alternate',
  })
  switch (action.kind) {
    case 'terminal':
      return true
    case 'native':
      // Left untouched on purpose: the browser's own copy and paste raise the clipboard events
      // xterm listens for, and they need the key's default action to do it.
      return false
    case 'input':
      event.preventDefault()
      term.input(action.data, true)
      return false
    case 'copy':
      event.preventDefault()
      // Raises a copy event on the terminal, which answers it with its selection. The async
      // clipboard API is not used: the app grants pages no permissions.
      document.execCommand('copy')
      term.clearSelection()
      return false
    case 'select-all':
      event.preventDefault()
      term.selectAll()
      return false
    case 'scroll':
      event.preventDefault()
      if (action.to === 'top') term.scrollToTop()
      else if (action.to === 'bottom') term.scrollToBottom()
      else term.scrollPages(action.to === 'page-up' ? -1 : 1)
      return false
  }
}

export interface TerminalSurfaceProps {
  readonly terminalId: string
  /** The shell has exited: its output stays readable, and nothing takes input. */
  readonly exited: boolean
}

/**
 * The xterm view of one terminal. Mounting opens a stream to the shell in main and replays
 * what it has printed; unmounting closes the stream and frees the view, while the shell keeps
 * running and main keeps its output for the next mount.
 */
export function TerminalSurface(props: TerminalSurfaceProps): ReactNode {
  const { terminalId, exited } = props
  const mountRef = useRef<HTMLDivElement>(null)
  const termRef = useRef<Terminal | null>(null)
  const fitRef = useRef<(() => void) | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)

  const theme = useTerminalTheme()
  const { fontFamily, fontSize } = useEffectiveTerminalFont()
  const cursorStyle = useSettingsStore((state) => state.terminalCursorStyle)
  const cursorBlink = useSettingsStore((state) => state.terminalCursorBlink)

  // What the terminal is built with. xterm measures its cells on a canvas where CSS variables
  // do not resolve, so the font and the colours are handed over as concrete values; later
  // changes reach the live terminal through the effects further down.
  const appearance = { theme, fontFamily, fontSize, cursorStyle, cursorBlink, exited }
  const appearanceRef = useRef(appearance)
  useEffect(() => {
    appearanceRef.current = appearance
  })

  useEffect(() => {
    const mount = mountRef.current
    const bridge = desktopBridge()
    if (mount === null || bridge === null) return

    const initial = appearanceRef.current
    const term = new Terminal({
      cursorStyle: initial.cursorStyle,
      cursorInactiveStyle: inactiveCursorStyleFor(initial.cursorStyle),
      cursorBlink: initial.cursorBlink,
      disableStdin: initial.exited,
      fontFamily: initial.fontFamily,
      fontSize: initial.fontSize,
      letterSpacing: 0,
      lineHeight: 1,
      scrollback: SCROLLBACK_LINES,
      // xterm's slider is as wide as its overview ruler; this is the app's scrollbar width.
      overviewRuler: { width: 4 },
      theme: xtermTheme(initial.theme),
      // A program that guesses the wrong background still gets readable text.
      minimumContrastRatio: 4.5,
      // Programs print arbitrary bytes, and xterm reports every malformed sequence it recovers
      // from. Under a fast binary stream those reports alone stall the window.
      logLevel: 'off',
      // Option stays the character composer on a Mac (Option+2 is @ on many layouts).
      macOptionIsMeta: false,
    })
    const fitAddon = new FitAddon()
    term.loadAddon(fitAddon)
    // Plain-text addresses and escape-sequence hyperlinks are two separate paths in xterm, and
    // each would otherwise open a window by itself. Both go through the app's one way out.
    term.loadAddon(new WebLinksAddon((_event, uri) => openTerminalLink(uri)))
    term.options.linkHandler = { activate: (_event, uri) => openTerminalLink(uri) }

    // xterm owns this element, not React, so a remount never finds a stale terminal inside
    // the node React keeps.
    const host = document.createElement('div')
    host.className = 'h-full w-full overflow-hidden'
    mount.appendChild(host)
    term.open(host)
    termRef.current = term

    // Until the replay is drawn the grid is the shell's own, so its output lands where it was
    // printed. Only after that does the pane's size become the shell's.
    let replaying = true
    let closed = false

    const fit = (): void => {
      if (closed || replaying || !host.isConnected) return
      if (host.clientWidth < MIN_FIT_PX || host.clientHeight < MIN_FIT_PX) return
      const proposed = fitAddon.proposeDimensions()
      if (proposed === undefined) return
      const { cols, rows } = proposed
      if (!Number.isFinite(cols) || !Number.isFinite(rows) || cols < 2 || rows < 1) return
      if (cols !== term.cols || rows !== term.rows) term.resize(cols, rows)
    }
    fitRef.current = fit

    // xterm parses on timers, and a hidden window's timers run about once a second. Main holds
    // a shell back until its output is confirmed as drawn, so confirming at that pace would
    // slow a build to a crawl whenever the app is in the background. While the window is
    // hidden, output is confirmed on arrival and queued; past the limit the rest is skipped,
    // and the terminal is redrawn from what main kept once the window is back.
    let backlog = 0
    let skipped = false
    let redraw = false
    let opened = false

    const draw = (data: string, done: () => void): void => {
      if (data.length === 0) {
        done()
      } else if (!document.hidden) {
        term.write(data, done)
      } else {
        done()
        if (skipped) return
        if (backlog + data.length > HIDDEN_BACKLOG_LIMIT) {
          skipped = true
          return
        }
        backlog += data.length
        term.write(data, () => {
          backlog -= data.length
        })
      }
    }

    const connect = (): TerminalStream =>
      openTerminalStream(bridge, terminalId, {
        onOpen: (terminal) => {
          if (redraw) {
            redraw = false
            term.write(RESET_SEQUENCE)
          }
          if (terminal.cols !== term.cols || terminal.rows !== term.rows) {
            term.resize(terminal.cols, terminal.rows)
          }
        },
        draw,
        onReplayed: () => {
          replaying = false
          fit()
          if (opened) return
          opened = true
          // A pane that opens in view takes the keyboard; one restored behind another tab does
          // not.
          if (host.clientWidth > 0 && host.clientHeight > 0) term.focus()
        },
        onError: (message) => setFailure(message),
      })
    let stream = connect()

    const handleVisibility = (): void => {
      if (document.hidden || !skipped) return
      skipped = false
      redraw = true
      replaying = true
      stream.close()
      stream = connect()
    }
    document.addEventListener('visibilitychange', handleVisibility)

    const input = term.onData((data) => stream.input(data))
    const resized = term.onResize(({ cols, rows }) => {
      if (!replaying) stream.resize(cols, rows)
    })
    term.attachCustomKeyEventHandler((event) => handleKey(term, event))

    let resizeTimer: number | null = null
    const observer = new ResizeObserver(() => {
      if (resizeTimer !== null) window.clearTimeout(resizeTimer)
      resizeTimer = window.setTimeout(() => {
        resizeTimer = null
        fit()
      }, RESIZE_DEBOUNCE_MS)
    })
    observer.observe(host)

    const releaseFocus = registerTerminalFocus(terminalId, () => term.focus())

    return () => {
      closed = true
      releaseFocus()
      document.removeEventListener('visibilitychange', handleVisibility)
      observer.disconnect()
      if (resizeTimer !== null) window.clearTimeout(resizeTimer)
      stream.close()
      input.dispose()
      resized.dispose()
      termRef.current = null
      fitRef.current = null
      host.remove()
      // xterm schedules work for the turn after it opens; disposing before that turn has run
      // (a mount that is immediately undone) leaves that work reading a torn-down terminal.
      window.setTimeout(() => term.dispose(), 0)
    }
  }, [terminalId, attempt])

  useEffect(() => {
    const term = termRef.current
    if (term === null) return
    term.options.theme = xtermTheme(theme)
  }, [theme])

  useEffect(() => {
    const term = termRef.current
    if (term === null) return
    term.options.fontFamily = fontFamily
    term.options.fontSize = fontSize
    // The cells changed size, so the same box now holds a different grid.
    fitRef.current?.()
  }, [fontFamily, fontSize])

  useEffect(() => {
    const term = termRef.current
    if (term === null) return
    term.options.cursorStyle = cursorStyle
    term.options.cursorInactiveStyle = inactiveCursorStyleFor(cursorStyle)
    term.options.cursorBlink = cursorBlink
  }, [cursorStyle, cursorBlink])

  useEffect(() => {
    const term = termRef.current
    if (term === null) return
    term.options.disableStdin = exited
  }, [exited])

  // `absolute inset-0` takes its size from the pane's box directly. A percentage-height chain
  // can still be unresolved at mount, and a terminal measured against it opens a few rows tall.
  return (
    <div className="absolute inset-0 bg-canvas">
      <div
        ref={mountRef}
        data-testid={`terminal-surface-${terminalId}`}
        className="h-full w-full p-2 ring-ring/60 ring-inset focus-within:ring-1"
      />
      {failure === null ? null : (
        <div className="absolute inset-0">
          <TerminalNotice
            testId={`terminal-pane-failed-${terminalId}`}
            tone="destructive"
            detail={null}
            action={
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setFailure(null)
                  setAttempt((current) => current + 1)
                }}
              >
                Retry
              </Button>
            }
          >
            {failure}
          </TerminalNotice>
        </div>
      )}
    </div>
  )
}
