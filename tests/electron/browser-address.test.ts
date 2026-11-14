import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  BROWSER_ADDRESS_MAX_LENGTH,
  BROWSER_TITLE_REPORT_LENGTH,
  BROWSER_URL_REPORT_LENGTH,
  browserAddress,
  browserUserAgent,
  loadFailureMessage,
  reportedTitle,
  reportedUrl,
} from '../../apps/desktop/src/main/browser/address.mts'

describe('address field: what a tab loads', () => {
  it('keeps a full web address as it is', () => {
    assert.equal(
      browserAddress('https://github.com/acme/eval/pull/12'),
      'https://github.com/acme/eval/pull/12',
    )
    assert.equal(browserAddress('http://localhost:8787/health'), 'http://localhost:8787/health')
    assert.equal(browserAddress('  https://example.com/a?b=1#c  '), 'https://example.com/a?b=1#c')
  })

  it('reads a host as https', () => {
    assert.equal(browserAddress('github.com/acme/eval'), 'https://github.com/acme/eval')
    assert.equal(browserAddress('example.com'), 'https://example.com/')
    assert.equal(browserAddress('ci.example.com:8443/runs/7'), 'https://ci.example.com:8443/runs/7')
  })

  it('reads this machine and the local network as plain http', () => {
    assert.equal(browserAddress('localhost:3000'), 'http://localhost:3000/')
    assert.equal(browserAddress('localhost'), 'http://localhost/')
    assert.equal(browserAddress('app.localhost:5173/a?b#c'), 'http://app.localhost:5173/a?b#c')
    assert.equal(browserAddress('127.0.0.1:8787/health'), 'http://127.0.0.1:8787/health')
    assert.equal(browserAddress('192.168.1.20:8080'), 'http://192.168.1.20:8080/')
    assert.equal(browserAddress('[::1]:5173'), 'http://[::1]:5173/')
    assert.equal(browserAddress('devbox:3000/admin'), 'http://devbox:3000/admin')
  })

  it('keeps the port that was typed, even one a scheme would drop', () => {
    assert.equal(browserAddress('localhost:443'), 'http://localhost:443/')
    assert.equal(browserAddress('example.com:80'), 'https://example.com:80/')
  })

  it('refuses every scheme that is not http or https', () => {
    for (const address of [
      'file:///etc/passwd',
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'about:blank',
      'chrome://gpu',
      'devtools://devtools/bundled/inspector.html',
      'view-source:https://example.com',
      'blob:https://example.com/1',
      'ftp://example.com/file',
      'ws://example.com',
      'mailto:someone@example.com',
      'vscode://file/etc/passwd',
      'adamant://settings',
      'smb://attacker.example/share',
    ]) {
      assert.equal(browserAddress(address), null, address)
    }
  })

  it('never returns anything but an http or https address', () => {
    for (const address of ['javascript:0', 'tel:123', 'JaVaScRiPt:alert(1)', 'x:1/y']) {
      const href = browserAddress(address)
      assert.ok(href === null || /^https?:\/\//.test(href), `${address} -> ${String(href)}`)
    }
  })

  it('refuses what is not an address at all', () => {
    for (const address of [
      '',
      '   ',
      'github',
      'pull request 12',
      '12345',
      'someone@example.com',
      'exa\u0000mple.com',
      'example.com\u202egpj.exe',
      'exam\u200bple.com',
      'https://',
      'localhost:99999',
    ]) {
      assert.equal(browserAddress(address), null, JSON.stringify(address))
    }
  })

  it('refuses an address too long to have been typed', () => {
    const long = `example.com/${'a'.repeat(BROWSER_ADDRESS_MAX_LENGTH)}`
    assert.equal(browserAddress(long), null)
  })
})

describe('what main reports about a page', () => {
  it('reports web addresses only, and bounds them', () => {
    assert.equal(reportedUrl('https://github.com/acme'), 'https://github.com/acme')
    assert.equal(reportedUrl('about:blank'), '')
    assert.equal(reportedUrl('chrome-error://chromewebdata/'), '')
    assert.equal(reportedUrl('file:///etc/passwd'), '')
    const long = reportedUrl(`https://example.com/${'a'.repeat(BROWSER_URL_REPORT_LENGTH)}`)
    assert.equal(long.length, BROWSER_URL_REPORT_LENGTH)
  })

  it('reports a title as one bounded line', () => {
    assert.equal(reportedTitle('  Fix the\n\tflaky   test  '), 'Fix the flaky test')
    assert.equal(reportedTitle('safe\u202egnp.exe'), 'safegnp.exe')
    assert.equal(reportedTitle('a\u0000b'), 'a b')
    assert.equal(reportedTitle('x'.repeat(1000)).length, BROWSER_TITLE_REPORT_LENGTH)
  })

  it('does not tell a page which app it is in', () => {
    const mac =
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) adamant/0.1.0 Chrome/146.0.0.0 Electron/45.1.0 Safari/537.36'
    assert.equal(
      browserUserAgent(mac),
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36',
    )
    const windows =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Adamant/1.2.3-beta.1 Chrome/146.0.0.0 Electron/45.1.0 Safari/537.36'
    assert.doesNotMatch(browserUserAgent(windows), /adamant|electron/i)
    assert.match(browserUserAgent(windows), /Chrome\/146\.0\.0\.0 Safari\/537\.36$/)
  })
})

describe('a failed load, in words', () => {
  it('explains the failures a developer meets most', () => {
    assert.equal(
      loadFailureMessage(-102, 'ERR_CONNECTION_REFUSED'),
      'Nothing is listening at this address. Is the server running? (ERR_CONNECTION_REFUSED)',
    )
    assert.match(loadFailureMessage(-105, 'ERR_NAME_NOT_RESOLVED'), /could not be found/)
    assert.match(loadFailureMessage(-106, 'ERR_INTERNET_DISCONNECTED'), /offline/)
  })

  it('says a certificate was not trusted rather than loading the page', () => {
    assert.equal(
      loadFailureMessage(-202, 'ERR_CERT_AUTHORITY_INVALID'),
      "The site's certificate is not trusted, so the page was not loaded (ERR_CERT_AUTHORITY_INVALID).",
    )
  })

  it('falls back to the error name, and to the code when there is no name', () => {
    assert.equal(
      loadFailureMessage(-324, 'ERR_SOMETHING_NEW'),
      'The page could not be loaded (ERR_SOMETHING_NEW).',
    )
    assert.equal(loadFailureMessage(-7, ''), 'The page could not be loaded (error -7).')
    assert.equal(
      loadFailureMessage(-7, '<b>not an error name</b>'),
      'The page could not be loaded (error -7).',
    )
  })
})
