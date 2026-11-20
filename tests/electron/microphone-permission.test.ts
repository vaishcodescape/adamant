import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  allowMicrophoneOnly,
  appPageMatcher,
  isMicrophoneRequest,
  type MicrophoneSession,
} from '../../apps/desktop/src/main/harden.mts'

const DEV = 'http://localhost:5173/'
const ENTRY =
  'file:///Applications/Adamant.app/Contents/Resources/app.asar/dist/renderer/index.html'

describe('appPageMatcher', () => {
  const isAppPage = appPageMatcher(DEV, ENTRY)

  it("knows the dev server and the bundled renderer as the app's pages", () => {
    assert.equal(isAppPage('http://localhost:5173/#/home'), true)
    assert.equal(isAppPage(ENTRY), true)
    assert.equal(isAppPage(`${ENTRY}#/heals/1`), true)
  })

  it('does not mistake look-alikes or other files for the app', () => {
    assert.equal(isAppPage('http://localhost:5174/'), false)
    assert.equal(isAppPage('http://localhost:5173.evil.test/'), false)
    assert.equal(isAppPage('https://github.com/'), false)
    assert.equal(isAppPage('file:///Users/me/Downloads/page.html'), false)
    assert.equal(isAppPage('not a url'), false)
  })

  it('without a dev server, only the bundled renderer counts', () => {
    const packaged = appPageMatcher(null, ENTRY)
    assert.equal(packaged('http://localhost:5173/'), false)
    assert.equal(packaged(ENTRY), true)
  })
})

describe('isMicrophoneRequest', () => {
  const isAppPage = appPageMatcher(DEV, ENTRY)

  it('allows audio alone from an app page', () => {
    assert.equal(
      isMicrophoneRequest('media', { requestingUrl: DEV, mediaTypes: ['audio'] }, isAppPage),
      true,
    )
  })

  it('refuses the camera, the screen, other pages and other permissions', () => {
    const app = { requestingUrl: DEV }
    assert.equal(
      isMicrophoneRequest('media', { ...app, mediaTypes: ['audio', 'video'] }, isAppPage),
      false,
    )
    assert.equal(isMicrophoneRequest('media', { ...app, mediaTypes: ['video'] }, isAppPage), false)
    assert.equal(isMicrophoneRequest('media', { ...app, mediaTypes: [] }, isAppPage), false)
    assert.equal(
      isMicrophoneRequest(
        'media',
        { requestingUrl: 'https://evil.test/', mediaTypes: ['audio'] },
        isAppPage,
      ),
      false,
    )
    assert.equal(isMicrophoneRequest('geolocation', app, isAppPage), false)
    assert.equal(isMicrophoneRequest('notifications', app, isAppPage), false)
  })
})

type RequestHandler = Parameters<MicrophoneSession['setPermissionRequestHandler']>[0]
type CheckHandler = Parameters<MicrophoneSession['setPermissionCheckHandler']>[0]

describe('allowMicrophoneOnly', () => {
  it('installs handlers that grant the microphone and refuse everything else', () => {
    const installed: { request: RequestHandler[]; check: CheckHandler[] } = {
      request: [],
      check: [],
    }
    allowMicrophoneOnly(
      {
        setPermissionRequestHandler: (handler) => void installed.request.push(handler),
        setPermissionCheckHandler: (handler) => void installed.check.push(handler),
      },
      appPageMatcher(DEV, ENTRY),
    )
    const [ask] = installed.request
    const [has] = installed.check
    assert.ok(ask && has)
    const answers: boolean[] = []
    const answer = (granted: boolean): void => void answers.push(granted)
    ask(null, 'media', answer, { requestingUrl: DEV, mediaTypes: ['audio'] })
    ask(null, 'media', answer, { requestingUrl: DEV, mediaTypes: ['video'] })
    ask(null, 'clipboard-read', answer, { requestingUrl: DEV })
    assert.deepEqual(answers, [true, false, false])

    assert.equal(
      has(null, 'media', 'http://localhost:5173', { mediaType: 'audio', requestingUrl: DEV }),
      true,
    )
    assert.equal(
      has(null, 'media', 'http://localhost:5173', { mediaType: 'video', requestingUrl: DEV }),
      false,
    )
    assert.equal(has(null, 'media', 'https://evil.test', { mediaType: 'audio' }), false)
    assert.equal(has(null, 'notifications', 'http://localhost:5173', { requestingUrl: DEV }), false)
  })
})
