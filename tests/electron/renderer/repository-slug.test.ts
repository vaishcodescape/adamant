import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { installBrowserStubs } from '../../helpers/renderer-env.ts'

installBrowserStubs()
const SRC = '../../../apps/desktop/src/renderer'
const { parseRepositorySlug } = await import(`${SRC}/lib/github/repository-slug.ts`)

describe('parseRepositorySlug', () => {
  it('reads owner/name', () => {
    assert.deepEqual(parseRepositorySlug('vaishcodescape/adamant'), {
      owner: 'vaishcodescape',
      name: 'adamant',
    })
    assert.deepEqual(parseRepositorySlug('  octo-cat/dot.files_1  '), {
      owner: 'octo-cat',
      name: 'dot.files_1',
    })
  })

  it('reads a pasted GitHub link, whatever follows the repository', () => {
    const expected = { owner: 'vaishcodescape', name: 'adamant' }
    assert.deepEqual(parseRepositorySlug('https://github.com/vaishcodescape/adamant'), expected)
    assert.deepEqual(
      parseRepositorySlug('https://github.com/vaishcodescape/adamant/pull/97/files'),
      expected,
    )
    assert.deepEqual(parseRepositorySlug('github.com/vaishcodescape/adamant.git'), expected)
    assert.deepEqual(parseRepositorySlug('vaishcodescape/adamant.git'), expected)
  })

  it('answers null for anything that does not name one repository', () => {
    for (const text of [
      '',
      '   ',
      'adamant',
      'owner/',
      '/name',
      'a/b/c',
      'owner/na me',
      '-owner/name',
      'owner--x/name',
      'owner/..',
      // The API takes no name with a leading dot, so asking about one would only be refused.
      'owner/.github',
      `${'o'.repeat(40)}/name`,
      `owner/${'n'.repeat(101)}`,
    ]) {
      assert.equal(parseRepositorySlug(text), null, JSON.stringify(text))
    }
  })
})
