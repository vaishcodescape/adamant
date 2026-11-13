import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  governTabContents,
  pageMayNavigate,
  refuseDevicesAndDownloads,
  schemeOf,
  TAB_OPEN_GESTURE_WINDOW_MS,
  type TabContents,
  type TabSession,
} from '../../apps/desktop/src/main/browser/policy.mts'

type Listener = (...args: never[]) => void

/** A stand-in for a tab's `webContents` that records what the policy installs and asks for. */
function fakeTab() {
  const listeners = new Map<string, Listener>()
  let windowOpenHandler:
    ((details: { url: string; disposition: string }) => { action: string }) | null = null
  const opened: { href: string; foreground: boolean }[] = []
  const refused: { what: string; scheme: string }[] = []
  let clock = 1_000_000

  const contents: TabContents = {
    on(event: string, listener: Listener) {
      listeners.set(event, listener)
      return contents
    },
    setWindowOpenHandler(handler) {
      windowOpenHandler = handler
    },
  }
  governTabContents(contents, {
    openTab: (href, foreground) => void opened.push({ href, foreground }),
    refused: (what, scheme) => void refused.push({ what, scheme }),
    now: () => clock,
  })

  /** Fires an event the way Electron does and reports whether the policy prevented it. */
  function fire(event: string, details: Record<string, unknown>, ...rest: unknown[]): boolean {
    const listener = listeners.get(event)
    assert.ok(listener, `${event} listener installed`)
    let prevented = false
    const payload = { ...details, preventDefault: () => void (prevented = true) }
    listener(payload as never, ...(rest as never[]))
    return prevented
  }

  return {
    opened,
    refused,
    willNavigate: (url: string) => fire('will-navigate', { url }, url),
    /** The event without its own `url`, as an Electron that only passes the argument sends it. */
    willNavigateByArgument: (url: string) => fire('will-navigate', {}, url),
    willRedirect: (url: string, isMainFrame: boolean) =>
      fire('will-redirect', { url, isMainFrame }),
    willFrameNavigate: (url: string, isMainFrame: boolean) =>
      fire('will-frame-navigate', { url, isMainFrame }),
    willPreventUnload: () => fire('will-prevent-unload', {}),
    willAttachWebview: () => fire('will-attach-webview', {}),
    input: (type: string) => {
      const listener = listeners.get('input-event')
      assert.ok(listener, 'input-event listener installed')
      listener({} as never, { type } as never)
    },
    wait: (ms: number) => void (clock += ms),
    windowOpen: (url: string, disposition = 'foreground-tab') => {
      assert.ok(windowOpenHandler, 'window open handler installed')
      return windowOpenHandler({ url, disposition }).action
    },
  }
}

const NOT_WEB = [
  'file:///etc/hosts',
  'javascript:alert(1)',
  'data:text/html,<p>hello</p>',
  'blob:https://example.com/5c0e',
  'chrome://settings',
  'devtools://devtools/bundled/inspector.html',
  'view-source:https://example.com',
  'vscode://file/tmp/x',
  'adamant://anything',
  'mailto:someone@example.com',
  'ms-msdt:/id',
  'not a url',
  '',
]

describe('where a page may take its tab', () => {
  it('lets the top frame go to http and https only', () => {
    assert.equal(pageMayNavigate('https://github.com/acme/eval/pull/1', true), true)
    assert.equal(pageMayNavigate('http://localhost:3000/', true), true)
    for (const url of [...NOT_WEB, 'about:blank', 'about:srcdoc']) {
      assert.equal(pageMayNavigate(url, true), false, url)
    }
  })

  it('lets a subframe also sit on the two empty documents, and nothing else', () => {
    assert.equal(pageMayNavigate('https://ads.example/frame', false), true)
    assert.equal(pageMayNavigate('about:blank', false), true)
    assert.equal(pageMayNavigate('about:srcdoc', false), true)
    for (const url of [...NOT_WEB, 'about:config', 'about:blank#x']) {
      assert.equal(pageMayNavigate(url, false), false, url)
    }
  })

  it('names a refused address by its scheme only', () => {
    assert.equal(schemeOf('javascript:alert(1)'), 'javascript:')
    assert.equal(schemeOf('file:///home/someone/notes.txt'), 'file:')
    assert.equal(schemeOf('not a url'), 'unparseable')
  })
})

describe('tab policy: navigation', () => {
  it('lets a page follow links across the web', () => {
    const tab = fakeTab()
    assert.equal(tab.willNavigate('https://github.com/acme/eval/actions/runs/7'), false)
    assert.equal(tab.willRedirect('https://login.example/sso', true), false)
    assert.equal(tab.willFrameNavigate('http://localhost:5173/preview', false), false)
    assert.deepEqual(tab.refused, [])
  })

  it('stops a link, a script or a redirect that leaves the web', () => {
    for (const url of NOT_WEB) {
      const tab = fakeTab()
      assert.equal(tab.willNavigate(url), true, `will-navigate ${url}`)
      assert.equal(tab.willNavigateByArgument(url), true, `will-navigate by argument ${url}`)
      assert.equal(tab.willRedirect(url, true), true, `will-redirect ${url}`)
      assert.equal(tab.willFrameNavigate(url, true), true, `will-frame-navigate ${url}`)
      assert.equal(tab.willFrameNavigate(url, false), true, `subframe ${url}`)
      assert.equal(tab.willRedirect(url, false), true, `subframe redirect ${url}`)
    }
  })

  it('reports what it stopped without the address', () => {
    const tab = fakeTab()
    tab.willNavigate('file:///home/someone/notes.txt')
    tab.willFrameNavigate('javascript:alert(1)', false)
    assert.deepEqual(tab.refused, [
      { what: 'navigation', scheme: 'file:' },
      { what: 'frame navigation', scheme: 'javascript:' },
    ])
  })

  it('does not let a page hold its tab with a beforeunload answer', () => {
    assert.equal(fakeTab().willPreventUnload(), true)
  })

  it('does not let a page embed a guest', () => {
    assert.equal(fakeTab().willAttachWebview(), true)
  })
})

describe('tab policy: new windows', () => {
  it('never gives a page a window, whatever it asks for', () => {
    const tab = fakeTab()
    tab.input('mouseDown')
    assert.equal(tab.windowOpen('https://github.com/acme/eval'), 'deny')
    assert.equal(tab.windowOpen('file:///etc/hosts'), 'deny')
    assert.equal(tab.windowOpen('about:blank', 'new-window'), 'deny')
  })

  it('opens a clicked link in a tab of the same panel', () => {
    const tab = fakeTab()
    tab.input('mouseDown')
    tab.input('mouseUp')
    tab.wait(40)
    tab.windowOpen('https://github.com/acme/eval/pull/2')
    assert.deepEqual(tab.opened, [
      { href: 'https://github.com/acme/eval/pull/2', foreground: true },
    ])
  })

  it('opens a middle or modified click behind the current tab', () => {
    const tab = fakeTab()
    tab.input('mouseDown')
    tab.windowOpen('https://example.com/docs', 'background-tab')
    assert.deepEqual(tab.opened, [{ href: 'https://example.com/docs', foreground: false }])
  })

  it('opens nothing for a page that was not clicked', () => {
    const tab = fakeTab()
    tab.windowOpen('https://ads.example/popup')
    tab.input('mouseMove')
    tab.input('mouseWheel')
    tab.input('keyUp')
    tab.windowOpen('https://ads.example/popup')
    assert.deepEqual(tab.opened, [])
    assert.deepEqual(tab.refused.at(-1), { what: 'new tab without a click', scheme: 'https:' })
  })

  it('opens one tab per click, however many the page asks for', () => {
    const tab = fakeTab()
    tab.input('mouseDown')
    for (let i = 0; i < 5; i += 1) tab.windowOpen(`https://ads.example/${String(i)}`)
    assert.deepEqual(tab.opened, [{ href: 'https://ads.example/0', foreground: true }])
  })

  it('stops counting a click once it is old', () => {
    const tab = fakeTab()
    tab.input('keyDown')
    tab.wait(TAB_OPEN_GESTURE_WINDOW_MS + 1)
    tab.windowOpen('https://ads.example/late')
    assert.deepEqual(tab.opened, [])
  })

  it('opens no tab on anything but the web, clicked or not', () => {
    for (const url of [...NOT_WEB, 'about:blank']) {
      const tab = fakeTab()
      tab.input('mouseDown')
      assert.equal(tab.windowOpen(url), 'deny', url)
      assert.deepEqual(tab.opened, [], url)
    }
  })

  it('spends the click on a refused address, so a second ask cannot ride on it', () => {
    const tab = fakeTab()
    tab.input('mouseDown')
    tab.windowOpen('javascript:void 0')
    tab.windowOpen('https://ads.example/popup')
    assert.deepEqual(tab.opened, [])
  })
})

describe('tab policy: the session', () => {
  it('grants no device and saves no download', () => {
    const installed: {
      device?: () => boolean
      download?: (event: { preventDefault(): void }) => void
    } = {}
    const session: TabSession = {
      setDevicePermissionHandler: (handler) => void (installed.device = handler),
      on: (_event, listener) => void (installed.download = listener),
    }

    refuseDevicesAndDownloads(session)

    const { device, download } = installed
    assert.ok(device && download, 'both handlers installed')
    assert.equal(device(), false)
    let cancelled = false
    download({ preventDefault: () => void (cancelled = true) })
    assert.equal(cancelled, true)
  })
})
