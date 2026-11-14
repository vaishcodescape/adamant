// Files attached to an Agent composer prompt. Main owns them: the renderer chooses through
// main's file picker, or hands over bytes it already holds, and gets back an id. On send the id is
// resolved here and the local host copies the file into the turn's checkout.
import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { app, dialog, nativeImage, type BrowserWindow } from 'electron'
import {
  AGENT_ATTACHMENT_MAX_BYTES,
  AGENT_ATTACHMENT_MAX_COUNT,
  type AgentAttachment,
  type AgentAttachmentBatch,
} from '@adamant/desktop-contract'
import { PublicError } from '../../../../packages/contract/src/errors.ts'
import {
  attachmentKind,
  attachmentStore,
  isAttachmentId,
  safeAttachmentName,
  type PromptAttachment,
} from '../../../../server/orchestrator/attachments.ts'

/** A queue is gone when the app quits, so an attachment this old belongs to no prompt. */
const KEEP_MS = 7 * 24 * 60 * 60 * 1000
const PREVIEW_HEIGHT = 96

const store = (): string => attachmentStore(join(app.getPath('userData'), 'orchestrator'))

const tooLarge = (name: string): string =>
  `${name} is larger than ${String(AGENT_ATTACHMENT_MAX_BYTES / (1024 * 1024))} MB.`

/** A small thumbnail for the chip. Anything the system cannot decode simply has none. */
function previewOf(path: string, kind: AgentAttachment['kind']): string | null {
  if (kind !== 'image') return null
  try {
    const image = nativeImage.createFromPath(path)
    if (image.isEmpty()) return null
    return image.resize({ height: PREVIEW_HEIGHT, quality: 'good' }).toDataURL()
  } catch {
    return null
  }
}

async function keep(
  name: string,
  write: (target: string) => Promise<void>,
): Promise<AgentAttachment> {
  const id = randomUUID()
  const safe = safeAttachmentName(name)
  const directory = join(store(), id)
  await mkdir(directory, { recursive: true })
  const target = join(directory, safe)
  try {
    await write(target)
    const { size } = await stat(target)
    const kind = attachmentKind(safe)
    return { id, name: safe, kind, size, preview: previewOf(target, kind) }
  } catch (error) {
    await rm(directory, { recursive: true, force: true })
    throw error
  }
}

/** The system file picker; each chosen file within the limits is copied into the store. */
export async function pickAgentAttachments(
  window: BrowserWindow | null,
  room: unknown,
): Promise<AgentAttachmentBatch> {
  if (typeof room !== 'number' || !Number.isInteger(room) || room < 0) {
    throw new PublicError('invalid', 'That file could not be attached.')
  }
  const limit = Math.min(room, AGENT_ATTACHMENT_MAX_COUNT)
  if (limit === 0) {
    throw new PublicError(
      'invalid',
      `A prompt takes up to ${String(AGENT_ATTACHMENT_MAX_COUNT)} files. Remove one first.`,
    )
  }
  const options: Electron.OpenDialogOptions = {
    title: 'Attach files',
    buttonLabel: 'Attach',
    properties: ['openFile', 'multiSelections'],
  }
  const chosen = await (window === null
    ? dialog.showOpenDialog(options)
    : dialog.showOpenDialog(window, options))
  const batch: AgentAttachmentBatch = { attachments: [], rejected: [] }
  if (chosen.canceled) return batch
  for (const path of chosen.filePaths) {
    const name = basename(path)
    if (batch.attachments.length >= limit) {
      batch.rejected.push(
        `${name} was left out: a prompt takes up to ${String(AGENT_ATTACHMENT_MAX_COUNT)} files.`,
      )
      continue
    }
    const found = await stat(path).catch(() => null)
    if (found === null || !found.isFile()) {
      batch.rejected.push(`${name} could not be read.`)
      continue
    }
    if (found.size > AGENT_ATTACHMENT_MAX_BYTES) {
      batch.rejected.push(tooLarge(name))
      continue
    }
    try {
      batch.attachments.push(await keep(name, (target) => copyFile(path, target)))
    } catch {
      batch.rejected.push(`${name} could not be read.`)
    }
  }
  return batch
}

/** A pasted or dropped file: the renderer holds its bytes, never a path to read from. */
export async function addAgentAttachment(name: unknown, bytes: unknown): Promise<AgentAttachment> {
  if (typeof name !== 'string' || name.length === 0 || name.length > 1024) {
    throw new PublicError('invalid', 'That file could not be attached.')
  }
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
    throw new PublicError('invalid', `${safeAttachmentName(name)} is empty.`)
  }
  if (bytes.byteLength > AGENT_ATTACHMENT_MAX_BYTES) {
    throw new PublicError('invalid', tooLarge(safeAttachmentName(name)))
  }
  return keep(name, (target) => writeFile(target, bytes))
}

export async function removeAgentAttachment(id: unknown): Promise<void> {
  if (!isAttachmentId(id)) throw new PublicError('invalid', 'That attachment is not known.')
  await rm(join(store(), id), { recursive: true, force: true })
}

/**
 * The files behind the ids a prompt was sent with, as the task prompt lists them. An id that is
 * not in the store any more is left out rather than failing the prompt.
 */
export async function resolveAgentAttachments(ids: unknown): Promise<PromptAttachment[]> {
  if (!Array.isArray(ids)) return []
  const found: PromptAttachment[] = []
  for (const id of ids.slice(0, AGENT_ATTACHMENT_MAX_COUNT)) {
    if (!isAttachmentId(id) || found.some((attachment) => attachment.id === id)) continue
    const directory = join(store(), id)
    const [name] = await readdir(directory).catch(() => [])
    if (name === undefined || safeAttachmentName(name) !== name) continue
    const file = await stat(join(directory, name)).catch(() => null)
    if (file === null || !file.isFile() || file.size > AGENT_ATTACHMENT_MAX_BYTES) continue
    found.push({ id, name, size: file.size })
  }
  return found
}

/** Drops attachments too old to belong to a prompt still waiting. Run once, at startup. */
export async function pruneAgentAttachments(now = Date.now()): Promise<void> {
  const root = store()
  for (const id of await readdir(root).catch(() => [])) {
    if (!isAttachmentId(id)) continue
    const directory = join(root, id)
    const found = await stat(directory).catch(() => null)
    if (found !== null && now - found.mtimeMs > KEEP_MS) {
      await rm(directory, { recursive: true, force: true })
    }
  }
}
