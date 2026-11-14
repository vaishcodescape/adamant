import { type ReactNode } from 'react'
import { Check, Copy, Eye, Link as LinkIcon, User } from 'lucide-react'
import { externalUrl } from '@adamant/desktop-contract'
import { useCopyText } from '@/components/auth/use-copy-text'
import { Button } from '@/components/ui/button'

/** One line of "who can see this". */
export interface SharingViewer {
  readonly id: string
  readonly name: string
  /** What they can see it through: "This computer", "Through the pull request on GitHub". */
  readonly note: string
  readonly you: boolean
}

export interface SharingLink {
  /** What the link goes to, for the button: "pull request", "repository". */
  readonly kind: string
  readonly url: string
}

interface SharingPanelProps {
  /** Prefix for test ids, e.g. `heal` gives `heal-sharing`. */
  readonly testId: string
  readonly viewers: ReadonlyArray<SharingViewer>
  /** The link to hand someone, or null when there is nothing on the web to link to. */
  readonly link: SharingLink | null
  /** Said in place of the link when there is none. */
  readonly noLinkNote: string
  /** Builds the Markdown summary when asked; null while what it summarises is not loaded. */
  readonly summary: (() => string) | null
  /** What the summary covers, for the button's caption: "this heal". */
  readonly summaryOf: string
}

const SECTION_HEADING = 'px-2 pt-3 pb-1 text-ui-xs font-medium text-muted-foreground'

function CopyButton(props: {
  readonly testId: string
  readonly label: string
  readonly disabled: boolean
  readonly text: () => string
}): ReactNode {
  const { copied, failed, copy } = useCopyText()
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={props.disabled}
      data-testid={props.testId}
      onClick={() => copy(props.text())}
      className="justify-start"
    >
      {copied ? <Check data-icon="inline-start" /> : <Copy data-icon="inline-start" />}
      <span aria-live="polite">{copied ? 'Copied' : failed ? 'Could not copy' : props.label}</span>
    </Button>
  )
}

/**
 * Who can see this work, and the two things there are to hand someone: a link and a summary.
 * There is no invitation here because there is nothing to send one with yet, and it says so.
 */
export function SharingPanel(props: SharingPanelProps): ReactNode {
  const { link, summary, testId } = props
  // Main checks a URL before it opens one; this keeps a non-web scheme out of an href at all.
  const href = link === null ? null : externalUrl(link.url)
  return (
    <div data-testid={`${testId}-sharing`} className="flex flex-col pb-2">
      <p className={SECTION_HEADING}>Who can see this</p>
      <ul className="flex flex-col gap-0.5">
        {props.viewers.map((viewer) => (
          <li key={viewer.id} className="flex min-h-8 items-center gap-2 rounded-md px-2 py-1">
            <span
              aria-hidden
              className="flex size-6 shrink-0 items-center justify-center rounded-full bg-foreground/5 text-muted-foreground"
            >
              {viewer.you ? <User className="size-3.5" /> : <Eye className="size-3.5" />}
            </span>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-ui-sm">{viewer.name}</span>
              <span className="text-ui-xs text-pretty text-muted-foreground">{viewer.note}</span>
            </span>
          </li>
        ))}
      </ul>

      <p className={SECTION_HEADING}>Share</p>
      <div className="flex flex-col gap-1.5 px-2">
        {link === null || href === null ? (
          <p className="text-ui-xs text-pretty text-muted-foreground">{props.noLinkNote}</p>
        ) : (
          <>
            <CopyButton
              testId={`${testId}-sharing-copy-link`}
              label={`Copy link to the ${link.kind}`}
              disabled={false}
              text={() => href}
            />
            <a
              href={href}
              target="_blank"
              rel="noreferrer"
              className="flex min-w-0 items-center gap-1.5 rounded-sm text-ui-xs text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              <LinkIcon aria-hidden className="size-3 shrink-0" />
              <span className="truncate">{href.replace(/^https?:\/\//, '')}</span>
            </a>
          </>
        )}
        <CopyButton
          testId={`${testId}-sharing-copy-summary`}
          label="Copy summary"
          disabled={summary === null}
          text={() => (summary === null ? '' : summary())}
        />
        <p className="text-ui-xs text-pretty text-muted-foreground">
          A Markdown summary of {props.summaryOf}, to paste into a pull request, an issue or a
          message.
        </p>
      </div>

      <p className="px-2 pt-4 text-ui-xs text-pretty text-muted-foreground">
        Adamant cannot invite people yet. To show someone this work, send them the link or the
        summary.
      </p>
    </div>
  )
}
