import { useEffect, type RefObject } from 'react'
import { registerSettingsEscapeConsumer } from '@/components/settings/settings-escape-consumers'

/**
 * Gives Escape to an inline editor inside a settings row (a field that opened in place) while
 * the keyboard is in it, so the key closes the field and not the whole Settings modal.
 *
 * The modal closes on Escape before any handler in the body runs, which is why this registers
 * with the modal's own consumer stack instead of stopping the event. In the routed Settings tab
 * there is no modal and nothing asks the stack: the editor's own `onKeyDown` handles the key
 * there, so an editor wires both.
 */
export function useSettingsInlineEscape(
  container: RefObject<HTMLElement | null>,
  active: boolean,
  onEscape: () => void,
): void {
  useEffect(() => {
    if (!active) return
    return registerSettingsEscapeConsumer(() => {
      const element = container.current
      if (element === null || !element.contains(document.activeElement)) return false
      onEscape()
      return true
    })
  }, [active, container, onEscape])
}
