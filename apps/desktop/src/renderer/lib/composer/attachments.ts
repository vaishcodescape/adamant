import {
  AGENT_ATTACHMENT_MAX_BYTES,
  AGENT_ATTACHMENT_MAX_COUNT,
  type AgentAttachment,
} from '@adamant/desktop-contract'

export const ATTACHMENTS_FULL = `A prompt takes up to ${String(AGENT_ATTACHMENT_MAX_COUNT)} files. Remove one first.`

/** Why Send waits while a paste or drop is still being read in. */
export const ATTACHING_REASON = 'A file is still being attached.'

/** Send is held until every in-flight file has an id, so a prompt cannot leave one behind. */
export function attachingBlock(adding: number): string | null {
  return adding > 0 ? ATTACHING_REASON : null
}

export function attachmentSizeLabel(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`
  if (bytes < 1024 * 1024) return `${String(Math.max(1, Math.round(bytes / 1024)))} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/** How many more files a prompt holding `held` can take. */
export function attachmentRoom(held: number): number {
  return Math.max(0, AGENT_ATTACHMENT_MAX_COUNT - held)
}

/**
 * Which of the files a paste or drop brought can be sent to main, and one sentence for each that
 * cannot. Main checks the same limits again; this only saves reading a file that will be refused.
 */
export function admitFiles<Item extends { readonly name: string; readonly size: number }>(
  files: ReadonlyArray<Item>,
  held: number,
): { readonly admitted: Item[]; readonly rejected: string[] } {
  const admitted: Item[] = []
  const rejected: string[] = []
  const room = attachmentRoom(held)
  for (const file of files) {
    const name = file.name.length > 0 ? file.name : 'That file'
    if (file.size === 0) rejected.push(`${name} is empty.`)
    else if (file.size > AGENT_ATTACHMENT_MAX_BYTES) {
      rejected.push(
        `${name} is larger than ${String(AGENT_ATTACHMENT_MAX_BYTES / (1024 * 1024))} MB.`,
      )
    } else if (admitted.length >= room) {
      rejected.push(
        `${name} was left out: a prompt takes up to ${String(AGENT_ATTACHMENT_MAX_COUNT)} files.`,
      )
    } else admitted.push(file)
  }
  return { admitted, rejected }
}

/** A pasted screenshot arrives as `image.png` every time; the time tells two of them apart. */
export function pastedFileName(name: string, at: Date): string {
  if (name !== 'image.png') return name
  const two = (value: number): string => String(value).padStart(2, '0')
  return `Pasted image ${two(at.getHours())}.${two(at.getMinutes())}.${two(at.getSeconds())}.png`
}

export type { AgentAttachment }
