import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  newTab,
  tabCleared,
  tabCommitted,
  tabCrashed,
  tabFailed,
  tabMovedInPage,
  tabRequested,
  tabStartedLoading,
  tabStoppedLoading,
  tabTitled,
} from '../../apps/desktop/src/main/browser/state.mts'

const NO_HISTORY = { canGoBack: false, canGoForward: false }
const CAN_GO_BACK = { canGoBack: true, canGoForward: false }
const PULL = 'https://github.com/acme/eval/pull/12'
const RUN = 'https://github.com/acme/eval/actions/runs/7'
const REFUSED =
  'Nothing is listening at this address. Is the server running? (ERR_CONNECTION_REFUSED)'

/** A tab that has loaded the pull request and settled. */
function onPullRequest() {
  let tab = tabRequested(newTab('tab-1'), PULL)
  tab = tabCommitted(tabStartedLoading(tab), PULL, NO_HISTORY)
  tab = tabTitled(tab, 'Fix flaky test by octocat')
  return tabStoppedLoading(tab, PULL, NO_HISTORY)
}

describe('a browser tab, as the pane sees it', () => {
  it('starts with no page, no address and nowhere to go', () => {
    assert.deepEqual(newTab('tab-1'), {
      id: 'tab-1',
      url: '',
      title: '',
      loading: false,
      canGoBack: false,
      canGoForward: false,
      view: 'blank',
      error: null,
    })
  })

  it('shows a typed address at once, before there is a page to draw', () => {
    const tab = tabRequested(newTab('tab-1'), PULL)
    assert.equal(tab.url, PULL)
    assert.equal(tab.loading, true)
    assert.equal(tab.view, 'blank')
  })

  it('has a page once the document arrives, and a title once the page gives one', () => {
    const arrived = tabCommitted(tabRequested(newTab('tab-1'), PULL), PULL, NO_HISTORY)
    assert.equal(arrived.view, 'page')
    assert.equal(arrived.title, '')
    assert.equal(arrived.loading, true, 'the page is still fetching what it needs')

    const settled = onPullRequest()
    assert.equal(settled.title, 'Fix flaky test by octocat')
    assert.equal(settled.loading, false)
    assert.equal(settled.view, 'page')
  })

  it('drops the last page title when another document arrives', () => {
    const next = tabCommitted(tabRequested(onPullRequest(), RUN), RUN, CAN_GO_BACK)
    assert.equal(next.url, RUN)
    assert.equal(next.title, '')
    assert.equal(next.canGoBack, true)
  })

  it('follows an address the page changes by itself, keeping its title', () => {
    const moved = tabMovedInPage(onPullRequest(), `${PULL}/files`, CAN_GO_BACK)
    assert.equal(moved.url, `${PULL}/files`)
    assert.equal(moved.title, 'Fix flaky test by octocat')
    assert.equal(moved.view, 'page')
  })

  it('treats a document that is not a web page as no page', () => {
    const blank = tabCommitted(onPullRequest(), '', NO_HISTORY)
    assert.equal(blank.view, 'blank')
    assert.equal(blank.url, '')
  })
})

describe('a load that is stopped', () => {
  it('goes back to the address of the page that is still there', () => {
    const leaving = tabRequested(onPullRequest(), 'https://slow.example/')
    assert.equal(leaving.url, 'https://slow.example/')
    const stopped = tabStoppedLoading(leaving, PULL, NO_HISTORY)
    assert.equal(stopped.url, PULL)
    assert.equal(stopped.loading, false)
    assert.equal(stopped.view, 'page')
  })

  it('keeps the typed address in a tab that never had a page', () => {
    const stopped = tabStoppedLoading(
      tabRequested(newTab('tab-1'), 'https://slow.example/'),
      '',
      NO_HISTORY,
    )
    assert.equal(stopped.url, 'https://slow.example/')
    assert.equal(stopped.view, 'blank')
    assert.equal(stopped.loading, false)
  })
})

describe('a load that fails', () => {
  const failed = () =>
    tabStoppedLoading(
      tabFailed(
        tabRequested(newTab('tab-1'), 'http://localhost:3000/'),
        REFUSED,
        'http://localhost:3000/',
        NO_HISTORY,
      ),
      'http://localhost:3000/',
      NO_HISTORY,
    )

  it('says why, and keeps the address so it can be tried again', () => {
    const tab = failed()
    assert.equal(tab.view, 'failed')
    assert.equal(tab.error, REFUSED)
    assert.equal(tab.url, 'http://localhost:3000/')
    assert.equal(tab.loading, false)
  })

  it('replaces the page it was leaving, title and all', () => {
    const tab = tabFailed(tabRequested(onPullRequest(), RUN), REFUSED, RUN, CAN_GO_BACK)
    assert.equal(tab.view, 'failed')
    assert.equal(tab.title, '')
    assert.equal(tab.url, RUN)
    assert.equal(tab.canGoBack, true, 'the page before it can still be gone back to')
  })

  it('keeps the address it had when the failed one is not one a tab may show', () => {
    const tab = tabFailed(tabRequested(newTab('tab-1'), RUN), REFUSED, null, NO_HISTORY)
    assert.equal(tab.url, RUN)
  })

  it('clears the reason on a retry, and has a page again once it arrives', () => {
    const retrying = tabRequested(failed(), 'http://localhost:3000/')
    assert.equal(retrying.error, null)
    assert.equal(retrying.loading, true)
    assert.equal(retrying.view, 'failed', 'still no page to draw until one arrives')

    const arrived = tabCommitted(retrying, 'http://localhost:3000/', NO_HISTORY)
    assert.equal(arrived.view, 'page')
    assert.equal(arrived.error, null)
  })
})

describe('a page whose process ends', () => {
  it('keeps its address, stops loading and loses its title', () => {
    const crashed = tabCrashed(tabStartedLoading(onPullRequest()))
    assert.equal(crashed.view, 'crashed')
    assert.equal(crashed.url, PULL)
    assert.equal(crashed.loading, false)
    assert.equal(crashed.title, '')
  })

  it('has a page again after a reload brings one', () => {
    const reloaded = tabCommitted(tabRequested(tabCrashed(onPullRequest()), PULL), PULL, NO_HISTORY)
    assert.equal(reloaded.view, 'page')
  })

  it('becomes a new tab again when there is no address to reload', () => {
    const cleared = tabCleared(tabCrashed(tabRequested(newTab('tab-1'), PULL)))
    assert.deepEqual(cleared, newTab('tab-1'))
  })
})
