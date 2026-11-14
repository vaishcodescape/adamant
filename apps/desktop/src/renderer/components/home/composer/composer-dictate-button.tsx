import { type ReactNode } from 'react'
import { Mic } from 'lucide-react'
import { toast } from 'sonner'
import { useFocusComposerEditor } from '@/components/home/composer/composer-focus-context'
import { ToolbarPillButton } from '@/components/home/toolbar/toolbar-buttons'
import { TooltipWrapper } from '@/components/ui/tooltip-wrapper'
import { bridgeMessage, desktopBridge } from '@/lib/api/data-client'
import { isMac } from '@/lib/keybindings/platform'

const DICTATION_FAILED = 'Dictation could not be started.'

/**
 * Starts the system's dictation in the prompt. It is the same action as Edit → Start Dictation,
 * so what is said is typed where the caret is, by the system, in the language it is set to.
 * Only macOS has that action to send; elsewhere there is no button rather than a dead one.
 */
export function ComposerDictateButton(): ReactNode {
  const focusEditor = useFocusComposerEditor()
  if (!isMac() || desktopBridge() === null) return null
  const start = (): void => {
    // Dictation types into the focused field, and the press just moved focus to this button.
    focusEditor()
    desktopBridge()
      ?.startDictation()
      .catch((error: unknown) => toast.error(bridgeMessage(error, DICTATION_FAILED)))
  }
  return (
    <TooltipWrapper label="Dictate" side="top" sideOffset={undefined} align={undefined}>
      <ToolbarPillButton
        aria-label="Dictate"
        data-testid="composer-dictate"
        className="size-7 shrink-0 justify-center px-0"
        // Down is swallowed so the caret never leaves the prompt; the click then starts it.
        onMouseDown={(event) => event.preventDefault()}
        onClick={start}
      >
        <Mic className="size-4" aria-hidden />
      </ToolbarPillButton>
    </TooltipWrapper>
  )
}
