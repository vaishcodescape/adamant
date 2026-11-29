import { useState, type ReactNode } from 'react'
import { FileText, ListTree, PenLine, Save } from 'lucide-react'
import { create } from 'zustand'
import { Button } from '@/components/ui/button'
import { bridgeMessage, desktopBridge } from '@/lib/api/data-client'
import {
  PLANS_DIRECTORY,
  planDocument,
  planFileName,
  revisePlanPrompt,
  splitPlanPrompt,
} from '@/lib/agent/plan-document'
import { queryClient } from '@/lib/query-client'
import { filesQueryKeys } from '@/lib/query-keys/files'
import { useMessageQueueStore } from '@/stores/composer/message-queue-store'

/** Where each answer's plan was saved, by sent prompt id; kept in memory like the transcript. */
const useSavedPlans = create<{
  readonly paths: Readonly<Record<string, string>>
  readonly save: (id: string, path: string) => void
}>((set) => ({
  paths: {},
  save: (id, path) => set((state) => ({ paths: { ...state.paths, [id]: path } })),
}))

/** Writes the plan under a free name, adding -2, -3… when the day's name is taken. */
async function writePlan(folder: string, request: string, plan: string): Promise<string> {
  const bridge = desktopBridge()
  if (bridge === null) throw new Error('Plans are saved in the desktop app.')
  await bridge.createWorkspaceDirectory(folder, PLANS_DIRECTORY).catch(() => undefined)
  const base = planFileName(request, new Date()).replace(/\.md$/, '')
  for (let attempt = 1; attempt <= 20; attempt += 1) {
    const path = attempt === 1 ? `${base}.md` : `${base}-${String(attempt)}.md`
    const written = await bridge.writeWorkspaceFile({
      folder,
      path,
      text: planDocument(request, plan),
      expectedRevision: null,
    })
    if (written.status === 'saved') {
      void queryClient.invalidateQueries({ queryKey: filesQueryKeys.ofFolder(folder) })
      return path
    }
  }
  throw new Error('Too many plans were saved today under that name.')
}

/**
 * Under a plan-mode answer: save it as a markdown file in the repository, then edit it like any
 * file and send it back — to be revised, or split into tasks that run in parallel.
 */
export function PlanDocumentRow(props: {
  readonly chatKey: string
  readonly sentId: string
  readonly folder: string
  readonly request: string
  readonly plan: string
  readonly onOpenFile?: ((path: string) => void) | undefined
}): ReactNode {
  const saved = useSavedPlans((state) => state.paths[props.sentId] ?? null)
  const remember = useSavedPlans((state) => state.save)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const act = async (work: () => Promise<void>, fallback: string): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      await work()
    } catch (reason) {
      setError(bridgeMessage(reason, fallback))
    } finally {
      setBusy(false)
    }
  }

  const save = () =>
    act(async () => {
      const path = await writePlan(props.folder, props.request, props.plan)
      remember(props.sentId, path)
      props.onOpenFile?.(path)
    }, 'The plan could not be saved.')

  /** Reads the file as it is now, edits included, and queues it for the agent. */
  const send = (path: string, mode: 'plan' | 'multi-task') =>
    act(async () => {
      const bridge = desktopBridge()
      if (bridge === null) throw new Error('Plans are sent from the desktop app.')
      const content = await bridge.readWorkspaceFile(props.folder, path)
      if (content.state !== 'text') throw new Error('The saved plan is gone or is not text.')
      const prompt =
        mode === 'plan' ? revisePlanPrompt(path, content.text) : splitPlanPrompt(path, content.text)
      if (
        !useMessageQueueStore
          .getState()
          .enqueue(props.chatKey, prompt, mode, [], undefined, props.folder)
      ) {
        throw new Error('The queue is full.')
      }
    }, 'The plan could not be sent.')

  return (
    <div className="flex flex-col gap-1" data-testid="plan-document">
      <div className="flex flex-wrap items-center gap-2">
        {saved === null ? (
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={busy}
            onClick={() => void save()}
          >
            <Save data-icon="inline-start" />
            Save as plan
          </Button>
        ) : (
          <>
            <code className="rounded-sm bg-foreground/5 px-1.5 py-0.5 text-code-xs break-all">
              {saved}
            </code>
            {props.onOpenFile ? (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => props.onOpenFile?.(saved)}
              >
                <FileText data-icon="inline-start" />
                Open
              </Button>
            ) : null}
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={busy}
              title="Send the file as it reads now, your edits and notes included, to be revised"
              onClick={() => void send(saved, 'plan')}
            >
              <PenLine data-icon="inline-start" />
              Revise with agent
            </Button>
            <Button
              type="button"
              size="xs"
              disabled={busy}
              title="Send the file as it reads now to be split into tasks you can pick and run"
              onClick={() => void send(saved, 'multi-task')}
            >
              <ListTree data-icon="inline-start" />
              Split into tasks
            </Button>
          </>
        )}
      </div>
      {error === null ? null : (
        <p role="alert" className="text-ui-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}
