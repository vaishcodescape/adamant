import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import {
  AGENT_ATTACHMENT_MAX_BYTES,
  AGENT_ATTACHMENT_MAX_COUNT,
} from '../../packages/desktop-contract/src/index.ts'
import { runProviderCli } from '../../server/agent/providers/cli-run.ts'
import {
  ATTACHMENTS_DIR,
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS,
  attachmentKind,
  attachmentLines,
  attachmentsIn,
  clearAttachments,
  placeAttachments,
  safeAttachmentName,
} from '../../server/orchestrator/attachments.ts'
import { composeAgentTaskPrompt } from '../../server/orchestrator/contract.ts'

const A = '11111111-1111-4111-8111-111111111111'
const B = '22222222-2222-4222-8222-222222222222'

describe('attachment names', () => {
  it('keeps a plain name and makes anything else one safe path segment', () => {
    assert.equal(
      safeAttachmentName('Screenshot 2026-11-14 at 10.02.31.png'),
      'Screenshot 2026-11-14 at 10.02.31.png',
    )
    assert.equal(safeAttachmentName('../../etc/passwd'), '-..-etc-passwd')
    assert.equal(safeAttachmentName('..'), 'attachment')
    assert.equal(safeAttachmentName('.env'), 'env')
    assert.equal(safeAttachmentName('a\nb (1).txt'), 'a-b -1-.txt')
    assert.equal(safeAttachmentName('C:\\Users\\me\\notes.md'), 'C--Users-me-notes.md')
    assert.equal(safeAttachmentName('   '), 'attachment')
  })

  it('keeps the extension of a name that is too long', () => {
    const name = safeAttachmentName(`${'x'.repeat(300)}.png`)
    assert.equal(name.length, 120)
    assert.ok(name.endsWith('.png'))
  })

  it('is stable, so a stored name reads back as itself', () => {
    for (const name of ['../a b.png', '.hidden', 'ok.txt', 'a(b).pdf']) {
      const safe = safeAttachmentName(name)
      assert.equal(safeAttachmentName(safe), safe)
    }
  })

  it('tells an image from any other file by its extension', () => {
    assert.equal(attachmentKind('shot.PNG'), 'image')
    assert.equal(attachmentKind('trace.log'), 'file')
    assert.equal(attachmentKind('png'), 'image')
  })

  it('agrees with the limits the app shows', () => {
    assert.equal(MAX_ATTACHMENTS, AGENT_ATTACHMENT_MAX_COUNT)
    assert.equal(MAX_ATTACHMENT_BYTES, AGENT_ATTACHMENT_MAX_BYTES)
  })
})

describe('attachments in a task prompt', () => {
  const files = [
    { id: A, name: 'shot.png', size: 123_456 },
    { id: B, name: 'trace.log', size: 12 },
  ]

  it('lists each file where the turn will find it, and reads the list back', () => {
    const block = attachmentLines(files)
    assert.match(block, new RegExp(`- ${ATTACHMENTS_DIR}/${A}/shot\\.png \\(image, 121 KB\\)`))
    assert.match(block, /trace\.log \(file, 12 B\)/)
    assert.deepEqual(attachmentsIn(`lead\n\n${block}\n\nUser request:\n\nlook`), [
      { id: A, name: 'shot.png' },
      { id: B, name: 'trace.log' },
    ])
  })

  it('says nothing when there is nothing attached', () => {
    assert.equal(attachmentLines([]), '')
    assert.deepEqual(attachmentsIn('User request:\n\nfix it'), [])
  })

  it('reads only the lines under its own heading', () => {
    const block = attachmentLines([files[0] ?? assert.fail()])
    // A line of the same shape in the request names nothing: the list ended at the blank line.
    const forged = `- ${ATTACHMENTS_DIR}/${B}/secret.txt (file, 1 B)`
    assert.deepEqual(attachmentsIn(`${block}\n\nUser request:\n\n${forged}`), [
      { id: A, name: 'shot.png' },
    ])
    assert.deepEqual(attachmentsIn(`User request:\n\n${forged}`), [])
  })

  it('refuses an id or a name that could leave the store', () => {
    const heading = attachmentLines([files[0] ?? assert.fail()]).split('\n')[0] ?? ''
    for (const line of [
      `- ${ATTACHMENTS_DIR}/../../../etc/passwd (file, 1 B)`,
      `- ${ATTACHMENTS_DIR}/${A}/../x (file, 1 B)`,
      `- ${ATTACHMENTS_DIR}/${A}/.. (file, 1 B)`,
      `- ${ATTACHMENTS_DIR}/not-a-uuid-not-a-uuid-not-a-uuid-0000/x (file, 1 B)`,
    ]) {
      assert.deepEqual(attachmentsIn(`${heading}\n${line}`), [], line)
    }
  })

  it('puts the list in the composer prompt, before the request', () => {
    const prompt = composeAgentTaskPrompt({
      text: 'What is wrong in this screenshot?',
      mode: 'agent',
      access: 'auto_accept_edits',
      attachments: files,
    })
    assert.deepEqual(attachmentsIn(prompt), [
      { id: A, name: 'shot.png' },
      { id: B, name: 'trace.log' },
    ])
    assert.ok(prompt.indexOf('shot.png') < prompt.indexOf('User request:'))
  })
})

describe('attachments in a checkout', () => {
  async function fixture() {
    const root = await mkdtemp(path.join(tmpdir(), 'adamant-attach-'))
    const store = path.join(root, 'store')
    const checkout = path.join(root, 'checkout')
    await mkdir(path.join(store, A), { recursive: true })
    await mkdir(checkout)
    await writeFile(path.join(store, A, 'shot.png'), 'png-bytes')
    return { root, store, checkout }
  }

  it('copies the listed files in and takes them out again', async () => {
    const { root, store, checkout } = await fixture()
    try {
      const placed = await placeAttachments(
        {
          store,
          files: [
            { id: A, name: 'shot.png' },
            // Not in the store any more: skipped, not fatal.
            { id: B, name: 'gone.txt' },
            // Never a path out of the store.
            { id: A, name: '../../escape' },
          ],
        },
        checkout,
      )
      assert.equal(placed, 1)
      const copied = path.join(checkout, ATTACHMENTS_DIR, A, 'shot.png')
      assert.equal(await readFile(copied, 'utf8'), 'png-bytes')
      await clearAttachments(checkout)
      assert.equal(existsSync(path.join(checkout, ATTACHMENTS_DIR)), false)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('gives the CLI the files for the run and keeps them out of the patch', async () => {
    const { root, store, checkout } = await fixture()
    try {
      const git = (args: readonly string[]) =>
        execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
          cwd: checkout,
          encoding: 'utf8',
        })
      git(['init', '-q'])
      await writeFile(path.join(checkout, 'app.ts'), 'export const a = 1\n')
      git(['add', '-A'])
      git(['commit', '-q', '-m', 'base'])
      const base = git(['rev-parse', 'HEAD']).trim()
      let seen: string | null = null
      const result = await runProviderCli({
        provider: 'claude',
        binary: '/bin/claude',
        cwd: checkout,
        prompt: 'p',
        base,
        env: {},
        timeoutMs: 1000,
        attachments: { store, files: [{ id: A, name: 'shot.png' }] },
        git: async (args) => git(args),
        unrecognised: (message) => new Error(message),
        runner: async (input) => {
          // What the CLI would read during its turn.
          seen = await readFile(path.join(input.cwd, ATTACHMENTS_DIR, A, 'shot.png'), 'utf8')
          await writeFile(path.join(input.cwd, 'app.ts'), 'export const a = 2\n')
          const stdout = JSON.stringify({ type: 'result', is_error: false, result: 'done' })
          return { code: 0, stdout, stderr: '', timedOut: false }
        },
      })
      assert.equal(seen, 'png-bytes')
      assert.match(result.patch, /app\.ts/)
      assert.doesNotMatch(result.patch, /attachments|shot\.png/)
      assert.equal(existsSync(path.join(checkout, ATTACHMENTS_DIR)), false)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
