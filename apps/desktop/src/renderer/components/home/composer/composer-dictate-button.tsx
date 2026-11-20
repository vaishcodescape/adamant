import { useEffect, useState, type ReactNode } from 'react'
import { Check, Mic, X } from 'lucide-react'
import { toast } from 'sonner'
import { useFocusComposerEditor } from '@/components/home/composer/composer-focus-context'
import { ToolbarPillButton } from '@/components/home/toolbar/toolbar-buttons'
import { MutedAgentSpinner } from '@/components/ui/agent-spinning-dots'
import { TooltipWrapper } from '@/components/ui/tooltip-wrapper'
import { useVoiceInput } from '@/hooks/use-voice-input'
import { desktopBridge } from '@/lib/api/data-client'
import { cn } from '@/lib/utils'
import { recordingClock, spacedTranscript } from '@/lib/voice/wav'

/**
 * Types `text` where the prompt's caret is, as if the user had typed it: the textarea's own
 * input event fires, so the composer's state and its undo history both follow.
 */
function typeIntoPrompt(text: string): boolean {
  const field = document.activeElement
  if (!(field instanceof HTMLTextAreaElement)) return false
  const start = field.selectionStart
  const end = field.selectionEnd
  const insert = spacedTranscript(field.value.slice(0, start), text, field.value.slice(end))
  if (insert === '') return true
  // `insertText` keeps Ctrl+Z working; it is still how Chromium types into a field from script.
  if (document.execCommand('insertText', false, insert)) return true
  field.setRangeText(insert, start, end, 'end')
  field.dispatchEvent(new Event('input', { bubbles: true }))
  return true
}

/**
 * Voice input for the prompt, on every platform. Press to record; the pill then shows the
 * microphone's level and how long it has run, with a check to stop and type what was said and a
 * cross (or Escape) to throw it away. The words are transcribed with OpenRouter on the key from
 * Settings → Providers and land at the caret.
 */
export function ComposerDictateButton(): ReactNode {
  const focusEditor = useFocusComposerEditor()
  const voice = useVoiceInput({
    onTranscript: (text) => {
      // Back in the prompt first: the press moved focus to the pill.
      focusEditor()
      if (!typeIntoPrompt(text)) toast.error('Click in the prompt and try again.')
    },
    onError: (message) => toast.error(message),
  })
  const { phase, cancel } = voice

  // Escape throws the recording away, before the composer's own Escape handling sees it.
  useEffect(() => {
    if (phase !== 'recording') return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      cancel()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [phase, cancel])

  if (desktopBridge() === null) return null

  if (phase === 'recording') {
    return (
      <div
        data-testid="composer-voice-recording"
        role="group"
        aria-label="Recording"
        className="flex h-7 shrink-0 items-center gap-1.5 rounded-full bg-destructive/10 pr-0.5 pl-2.5 text-ui-xs text-foreground"
      >
        <span aria-hidden className="relative flex size-2">
          <span className="absolute inset-0 rounded-full bg-destructive/60 motion-safe:animate-ping" />
          <span className="relative size-2 rounded-full bg-destructive" />
        </span>
        <LevelBars level={voice.level} />
        <RecordingClock startedAt={voice.startedAt} />
        <TooltipWrapper label="Discard (Esc)" side="top" sideOffset={undefined} align={undefined}>
          <button
            type="button"
            aria-label="Discard recording"
            data-testid="composer-voice-cancel"
            onMouseDown={(event) => event.preventDefault()}
            onClick={cancel}
            className="flex size-6 items-center justify-center rounded-full text-muted-foreground transition-colors outline-none hover:bg-foreground/10 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X className="size-3.5" aria-hidden />
          </button>
        </TooltipWrapper>
        <TooltipWrapper
          label="Stop and type it"
          side="top"
          sideOffset={undefined}
          align={undefined}
        >
          <button
            type="button"
            aria-label="Stop and transcribe"
            data-testid="composer-voice-stop"
            onMouseDown={(event) => event.preventDefault()}
            onClick={voice.stop}
            className="flex size-6 items-center justify-center rounded-full bg-foreground text-background transition-opacity outline-none hover:opacity-85 focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Check className="size-3.5" aria-hidden />
          </button>
        </TooltipWrapper>
      </div>
    )
  }

  const busy = phase === 'starting' || phase === 'transcribing'
  return (
    <TooltipWrapper
      label={phase === 'transcribing' ? 'Transcribing…' : 'Voice input'}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <ToolbarPillButton
        aria-label={phase === 'transcribing' ? 'Transcribing' : 'Voice input'}
        aria-busy={busy}
        data-testid="composer-dictate"
        data-phase={phase}
        disabled={busy}
        className={cn('shrink-0 justify-center', phase === 'transcribing' ? 'px-2' : 'size-7 px-0')}
        // Down is swallowed so the caret stays in the prompt, where the words will go.
        onMouseDown={(event) => event.preventDefault()}
        onClick={voice.start}
      >
        {busy ? <MutedAgentSpinner /> : <Mic className="size-4" aria-hidden />}
        {phase === 'transcribing' ? <span>Transcribing…</span> : null}
      </ToolbarPillButton>
    </TooltipWrapper>
  )
}

const BAR_WEIGHTS = [0.55, 0.85, 1, 0.75, 0.5]

/** Five bars that rise with the voice, so a dead microphone shows before the words go missing. */
function LevelBars(props: { readonly level: number }): ReactNode {
  return (
    <span aria-hidden className="flex h-3.5 items-center gap-[2px]">
      {BAR_WEIGHTS.map((weight, index) => (
        <span
          key={index}
          className="w-[3px] rounded-full bg-destructive/80 transition-[height] duration-75"
          style={{ height: `${String(Math.round(3 + props.level * weight * 11))}px` }}
        />
      ))}
    </span>
  )
}

/** A leaf with its own second tick, so only the clock repaints. */
function RecordingClock(props: { readonly startedAt: number | null }): ReactNode {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 500)
    return () => window.clearInterval(timer)
  }, [])
  const seconds = props.startedAt === null ? 0 : (now - props.startedAt) / 1000
  return <span className="w-8 tabular-nums">{recordingClock(seconds)}</span>
}
