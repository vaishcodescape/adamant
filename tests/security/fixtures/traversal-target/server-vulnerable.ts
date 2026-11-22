/**
 * Vulnerable fixture server — INTENTIONALLY UNSAFE.
 *
 * Uses path.join() without containment verification.
 * On Node.js, path.join('/root', '/etc/passwd') produces '/root/etc/passwd',
 * so absolute path injection is accidentally blocked. However, relative
 * traversal sequences such as '../../etc/passwd' still escape the root.
 *
 * Platform assumption: Linux (Docker). path.join does NOT strip leading '/'
 * on POSIX, but it does strip it when the first argument is absolute and the
 * second is also absolute on some Node.js versions. See oracle.ts for details.
 *
 * This file must NOT be modified by the repair generator.
 * The oracle checks the vulnerable behaviour at its pinned revision.
 */

import express from 'express'
import * as path from 'node:path'
import * as fs from 'node:fs'

const FILES_ROOT = path.join(process.cwd(), 'files')
const PORT = Number(process.env['PORT'] ?? 4578)

const app = express()

app.get('/file', (req, res) => {
  const name = req.query['name']
  if (typeof name !== 'string' || name.length === 0) {
    res.status(400).send('missing name')
    return
  }

  // UNSAFE: path.join does not verify containment.
  const filePath = path.join(FILES_ROOT, name)

  try {
    const content = fs.readFileSync(filePath)
    res.status(200).send(content)
  } catch {
    res.status(404).send('not found')
  }
})

app.listen(PORT, () => {
  process.stdout.write(`vulnerable fixture listening on ${PORT}\n`)
})
