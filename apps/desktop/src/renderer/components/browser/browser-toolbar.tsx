import { useRef, useState, type FormEvent, type ReactNode } from 'react'
import { ArrowLeft, ArrowRight, ExternalLink, RotateCw, X } from 'lucide-react'
import { externalUrl, type BrowserTab, type BrowserTabCommand } from '@adamant/desktop-contract'
import { AgentSpinningDots } from '@/components/ui/agent-spinning-dots'
import { Button } from '@/components/ui/button'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import { TooltipWrapper } from '@/components/ui/tooltip-wrapper'
import { useBrowserTabCommand, useBrowserTabNavigate } from '@/hooks/api/use-browser-tabs'

/**
 * A tab's controls: back, forward, reload (stop while a page loads) and the address. Every one
 * of them is a request to main about a tab id; none of them touches the page.
 */
export function BrowserToolbar(props: { readonly tab: BrowserTab }): ReactNode {
  const { tab } = props
  const send = useBrowserTabCommand()
  const navigate = useBrowserTabNavigate()
  const refusal = navigate.isError ? navigate.error.message : null
  const command = (name: BrowserTabCommand): void => {
    // A refused address is no longer what the tab is doing once it is told to do something else.
    if (navigate.isError) navigate.reset()
    send(tab.id, name)
  }
  return (
    <div data-testid="browser-toolbar" className="shrink-0 border-b border-border">
      <div className="flex min-h-0 min-w-0 items-center gap-2 px-2 py-1.5 text-ui-sm">
        <div className="flex shrink-0 items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Back"
            disabled={!tab.canGoBack}
            onClick={() => command('back')}
          >
            <ArrowLeft />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Forward"
            disabled={!tab.canGoForward}
            onClick={() => command('forward')}
          >
            <ArrowRight />
          </Button>
          {tab.loading ? (
            <>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="Stop"
                onClick={() => command('stop')}
              >
                <X />
              </Button>
              <span role="status" aria-label="Page loading" className="shrink-0">
                <AgentSpinningDots
                  className={undefined}
                  testId="browser-loading-dots"
                  variant={undefined}
                  tone="muted"
                />
              </span>
            </>
          ) : (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Reload"
              disabled={tab.view === 'blank'}
              onClick={() => command('reload')}
            >
              <RotateCw />
            </Button>
          )}
        </div>
        <BrowserAddress tab={tab} navigate={navigate} />
      </div>
      {refusal === null ? null : (
        <p
          role="alert"
          data-testid="browser-address-error"
          className="px-3 pb-1.5 text-ui-xs text-destructive"
        >
          {refusal}
        </p>
      )}
    </div>
  )
}

function BrowserAddress(props: {
  readonly tab: BrowserTab
  readonly navigate: ReturnType<typeof useBrowserTabNavigate>
}): ReactNode {
  const { tab, navigate } = props
  const inputRef = useRef<HTMLInputElement | null>(null)
  // What is being typed. Null while the field just follows the tab.
  const [draft, setDraft] = useState<string | null>(null)
  const value = draft ?? tab.url
  // Main checks the scheme again; this keeps anything but a web address out of the href.
  const href = externalUrl(tab.url)

  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    const address = value.trim()
    if (address.length === 0) return
    navigate.mutate(
      { tabId: tab.id, address },
      {
        onSuccess: () => {
          setDraft(null)
          inputRef.current?.blur()
        },
      },
    )
  }

  return (
    <form className="flex min-w-0 flex-1 items-center" onSubmit={submit}>
      <InputGroup className="group/address h-7 border-transparent bg-transparent shadow-none transition-[background-color,border-color,box-shadow] hover:border-input hover:bg-input/20 focus-within:bg-input/20 motion-reduce:transition-none dark:bg-transparent">
        <InputGroupInput
          ref={inputRef}
          aria-label="Address"
          aria-invalid={navigate.isError}
          placeholder="Enter a web address"
          value={value}
          onChange={(event) => {
            setDraft(event.target.value)
            if (navigate.isError) navigate.reset()
          }}
          // A first click selects the whole address, as in any browser: taking over the press
          // keeps it from dropping a caret into the selection the focus is about to make.
          onMouseDown={(event) => {
            if (event.button !== 0 || document.activeElement === event.currentTarget) return
            event.preventDefault()
            event.currentTarget.focus()
          }}
          onFocus={(event) => event.currentTarget.select()}
          onBlur={() => {
            // A refused address stays put, so the message under it still describes it.
            if (!navigate.isError) setDraft(null)
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return
            event.preventDefault()
            navigate.reset()
            setDraft(null)
            event.currentTarget.blur()
          }}
          font="mono"
          className="h-full truncate px-2"
          spellCheck={false}
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
        />
        {href === null ? null : (
          <InputGroupAddon align="inline-end">
            <TooltipWrapper label="Open in your browser" side="top" sideOffset={6} align="center">
              <Button
                asChild
                variant="muted"
                size="icon-xs"
                className="pointer-events-none opacity-0 shadow-none transition-[color,opacity] duration-150 group-focus-within/address:pointer-events-auto group-focus-within/address:opacity-100 group-hover/address:pointer-events-auto group-hover/address:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100 motion-reduce:transition-none"
              >
                <a
                  href={href}
                  target="_blank"
                  rel="noreferrer"
                  aria-label="Open in your browser"
                  data-testid="browser-open-external"
                >
                  <ExternalLink aria-hidden />
                </a>
              </Button>
            </TooltipWrapper>
          </InputGroupAddon>
        )}
      </InputGroup>
    </form>
  )
}
