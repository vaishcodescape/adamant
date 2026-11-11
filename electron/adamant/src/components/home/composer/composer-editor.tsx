import { type ReactNode, type Ref } from 'react'
import { COMPOSER_EDITOR_CLASSNAME } from '@/components/home/composer/composer-editor-classnames'
import { Textarea } from '@/components/ui/textarea'

interface ComposerEditorProps {
  readonly ref: Ref<HTMLTextAreaElement>
  readonly value: string
  readonly placeholder: string
  /** True while a send is in flight: the text stays readable and focused, but fixed. */
  readonly readOnly: boolean
  /** Off for Repair, whose text is a SHA or a link and would be underlined end to end. */
  readonly spellCheck: boolean
  readonly onChange: (value: string) => void
  readonly onSubmit: () => void
}

export function ComposerEditor({
  ref,
  value,
  placeholder,
  readOnly,
  spellCheck,
  onChange,
  onSubmit,
}: ComposerEditorProps): ReactNode {
  return (
    <Textarea
      ref={ref}
      variant="bare"
      rows={1}
      value={value}
      placeholder={placeholder}
      aria-label={placeholder}
      aria-busy={readOnly || undefined}
      readOnly={readOnly}
      spellCheck={spellCheck}
      autoCapitalize={spellCheck ? undefined : 'off'}
      autoCorrect={spellCheck ? undefined : 'off'}
      data-composer-editor=""
      data-testid="composer-editor"
      className={COMPOSER_EDITOR_CLASSNAME}
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={(event) => {
        // Enter sends, with or without the platform modifier; Shift+Enter is the newline. A
        // composing IME uses Enter to commit its candidate, which must not send half a word.
        if (event.key !== 'Enter' || event.shiftKey || event.altKey) return
        if (event.nativeEvent.isComposing) return
        event.preventDefault()
        onSubmit()
      }}
    />
  )
}
