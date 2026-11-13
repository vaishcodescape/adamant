import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  terminalKeyAction,
  type TerminalKeyContext,
  type TerminalKeyEvent,
} from '../../../apps/desktop/src/renderer/lib/terminal/terminal-keys.ts'

type Modifier = 'meta' | 'ctrl' | 'alt' | 'shift'

/** A key press: `press('c', 'ctrl', 'shift')`. Letters take their `KeyX` code. */
function press(key: string, ...modifiers: Modifier[]): TerminalKeyEvent {
  return {
    type: 'keydown',
    key,
    code: /^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : key,
    metaKey: modifiers.includes('meta'),
    ctrlKey: modifiers.includes('ctrl'),
    altKey: modifiers.includes('alt'),
    shiftKey: modifiers.includes('shift'),
  }
}

const on = (
  platform: TerminalKeyContext['platform'],
  overrides: Partial<TerminalKeyContext> = {},
): TerminalKeyContext => ({ platform, hasSelection: false, alternateScreen: false, ...overrides })

const kind = (event: TerminalKeyEvent, context: TerminalKeyContext): string =>
  terminalKeyAction(event, context).kind

describe('copy and paste on a Mac', () => {
  it('leaves Cmd+C and Cmd+V to the system, whose clipboard events the terminal answers', () => {
    assert.equal(kind(press('c', 'meta'), on('mac')), 'native')
    assert.equal(kind(press('v', 'meta'), on('mac')), 'native')
  })

  it('still interrupts with Ctrl+C, selection or not', () => {
    assert.equal(kind(press('c', 'ctrl'), on('mac')), 'terminal')
    assert.equal(kind(press('c', 'ctrl'), on('mac', { hasSelection: true })), 'terminal')
  })

  it('selects the terminal, not the page, on Cmd+A', () => {
    assert.equal(kind(press('a', 'meta'), on('mac')), 'select-all')
  })

  it('never turns another Cmd chord into text for the shell', () => {
    for (const key of ['k', 't', 'w', ',', '1']) {
      assert.equal(kind(press(key, 'meta'), on('mac')), 'native', key)
    }
  })
})

describe('copy and paste on Windows and Linux', () => {
  it('copies and pastes on Ctrl+Shift+C and Ctrl+Shift+V', () => {
    for (const platform of ['windows', 'linux'] as const) {
      assert.equal(kind(press('c', 'ctrl', 'shift'), on(platform)), 'copy')
      assert.equal(kind(press('v', 'ctrl', 'shift'), on(platform)), 'native')
    }
  })

  it('keeps a bare Ctrl+C as the interrupt when nothing is selected', () => {
    assert.equal(kind(press('c', 'ctrl'), on('windows')), 'terminal')
    assert.equal(kind(press('c', 'ctrl'), on('linux')), 'terminal')
  })

  it('copies on Ctrl+C with a selection on Windows only', () => {
    assert.equal(kind(press('c', 'ctrl'), on('windows', { hasSelection: true })), 'copy')
    assert.equal(kind(press('c', 'ctrl'), on('linux', { hasSelection: true })), 'terminal')
  })

  it('pastes on Ctrl+V on Windows, and leaves it to the shell on Linux', () => {
    assert.equal(kind(press('v', 'ctrl'), on('windows')), 'native')
    assert.equal(kind(press('v', 'ctrl'), on('linux')), 'terminal')
  })

  it('honours the Insert chords', () => {
    assert.equal(kind(press('Insert', 'ctrl'), on('linux')), 'copy')
    assert.equal(kind(press('Insert', 'shift'), on('linux')), 'native')
  })

  it('does not treat the Windows key or Alt chords as copy or paste', () => {
    assert.equal(kind(press('c', 'meta'), on('windows')), 'terminal')
    assert.equal(kind(press('c', 'ctrl', 'alt'), on('windows', { hasSelection: true })), 'terminal')
  })
})

describe('line editing and scrolling', () => {
  it('turns the Mac line-edit chords into what a shell understands', () => {
    assert.deepEqual(terminalKeyAction(press('ArrowLeft', 'meta'), on('mac')), {
      kind: 'input',
      data: '\x01',
    })
    assert.deepEqual(terminalKeyAction(press('ArrowRight', 'meta'), on('mac')), {
      kind: 'input',
      data: '\x05',
    })
    assert.deepEqual(terminalKeyAction(press('Backspace', 'meta'), on('mac')), {
      kind: 'input',
      data: '\x15',
    })
    assert.deepEqual(terminalKeyAction(press('ArrowLeft', 'alt'), on('mac')), {
      kind: 'input',
      data: '\x1bb',
    })
    assert.equal(kind(press('ArrowLeft', 'alt'), on('linux')), 'terminal')
  })

  it('scrolls the scrollback with the page keys and the platform’s Home and End chords', () => {
    assert.deepEqual(terminalKeyAction(press('PageUp'), on('linux')), {
      kind: 'scroll',
      to: 'page-up',
    })
    assert.deepEqual(terminalKeyAction(press('End', 'meta'), on('mac')), {
      kind: 'scroll',
      to: 'bottom',
    })
    assert.deepEqual(terminalKeyAction(press('Home', 'ctrl'), on('windows')), {
      kind: 'scroll',
      to: 'top',
    })
    assert.equal(kind(press('Home'), on('mac')), 'scroll')
    assert.equal(kind(press('Home'), on('linux')), 'terminal', 'Home edits the line off a Mac')
  })

  it('hands those keys to a full-screen program, which has no scrollback', () => {
    const inVim = { alternateScreen: true }
    assert.equal(kind(press('PageDown'), on('linux', inVim)), 'terminal')
    assert.equal(kind(press('Home', 'meta'), on('mac', inVim)), 'terminal')
    assert.equal(kind(press('End', 'ctrl'), on('windows', inVim)), 'terminal')
  })

  it('passes ordinary typing and key releases straight through', () => {
    assert.equal(kind(press('a'), on('mac')), 'terminal')
    assert.equal(kind(press('Enter'), on('windows')), 'terminal')
    assert.equal(kind({ ...press('c', 'meta'), type: 'keyup' }, on('mac')), 'terminal')
  })
})
