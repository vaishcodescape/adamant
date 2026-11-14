import { useCallback } from 'react'
import { toast } from 'sonner'
import { type AgentAttachment } from '@adamant/desktop-contract'
import { bridgeMessage, desktopBridge } from '@/lib/api/data-client'
import {
  ATTACHMENTS_FULL,
  admitFiles,
  attachmentRoom,
  pastedFileName,
} from '@/lib/composer/attachments'
import { draftAttachmentsOf, useComposerAttachmentStore } from '@/stores/composer/attachment-store'

const ATTACH_FAILED = 'That file could not be attached.'

const held = (chatKey: string): number =>
  draftAttachmentsOf(useComposerAttachmentStore.getState().drafts, chatKey).length

/** Forgets files main is keeping for a prompt that will not be sent. */
export function discardAttachments(attachments: ReadonlyArray<AgentAttachment>): void {
  const bridge = desktopBridge()
  if (bridge === null) return
  for (const attachment of attachments) {
    void bridge.removeAgentAttachment(attachment.id).catch(() => undefined)
  }
}

/** The files on one chat's draft, and the three ways to add one: picker, paste and drop. */
export function useComposerAttachments(chatKey: string) {
  const attachments = useComposerAttachmentStore((state) =>
    draftAttachmentsOf(state.drafts, chatKey),
  )
  const adding = useComposerAttachmentStore((state) =>
    Object.hasOwn(state.adding, chatKey) ? (state.adding[chatKey] ?? 0) : 0,
  )

  const pick = useCallback((): void => {
    const bridge = desktopBridge()
    if (bridge === null) return
    const room = attachmentRoom(held(chatKey))
    if (room === 0) {
      toast.error(ATTACHMENTS_FULL)
      return
    }
    bridge.pickAgentAttachments(room).then(
      (batch) => {
        useComposerAttachmentStore.getState().add(chatKey, batch.attachments)
        for (const reason of batch.rejected) toast.error(reason)
      },
      (error: unknown) => toast.error(bridgeMessage(error, ATTACH_FAILED)),
    )
  }, [chatKey])

  /** Files the page already holds: a paste or a drop. Each is read and handed to main. */
  const addFiles = useCallback(
    (files: ReadonlyArray<File>): void => {
      const bridge = desktopBridge()
      if (bridge === null || files.length === 0) return
      const { admitted, rejected } = admitFiles(files, held(chatKey))
      for (const reason of rejected) toast.error(reason)
      if (admitted.length === 0) return
      const store = useComposerAttachmentStore.getState()
      store.setAdding(chatKey, admitted.length)
      const now = new Date()
      for (const file of admitted) {
        file
          .arrayBuffer()
          .then((buffer) =>
            bridge.addAgentAttachment(pastedFileName(file.name, now), new Uint8Array(buffer)),
          )
          .then(
            (attachment) => useComposerAttachmentStore.getState().add(chatKey, [attachment]),
            (error: unknown) => toast.error(bridgeMessage(error, ATTACH_FAILED)),
          )
          .finally(() => useComposerAttachmentStore.getState().setAdding(chatKey, -1))
      }
    },
    [chatKey],
  )

  const remove = useCallback(
    (attachment: AgentAttachment): void => {
      useComposerAttachmentStore.getState().remove(chatKey, attachment.id)
      discardAttachments([attachment])
    },
    [chatKey],
  )

  return { attachments, adding, pick, addFiles, remove }
}
