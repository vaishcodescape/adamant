import { useState, type ReactNode } from 'react'
import { Check, Copy } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { parseMarkdown, type Block, type Inline } from '@/lib/markdown'
import { cn } from '@/lib/utils'

const CODE_CLASS = 'rounded bg-foreground/8 px-1 py-0.5 font-mono text-[0.85em]'

function Inlines(props: { readonly nodes: readonly Inline[] }): ReactNode {
  return props.nodes.map((node, index) => {
    switch (node.kind) {
      case 'text':
        return node.text
      case 'code':
        return (
          <code key={index} className={CODE_CLASS}>
            {node.text}
          </code>
        )
      case 'bold':
        return (
          <strong key={index} className="font-semibold">
            <Inlines nodes={node.children} />
          </strong>
        )
      case 'italic':
        return (
          <em key={index}>
            <Inlines nodes={node.children} />
          </em>
        )
      case 'link':
        return (
          <a
            key={index}
            href={node.href}
            target="_blank"
            rel="noreferrer noopener"
            className="text-primary underline underline-offset-2"
          >
            <Inlines nodes={node.children} />
          </a>
        )
    }
  })
}

function CodeBlock(props: { readonly language: string; readonly text: string }): ReactNode {
  const [copied, setCopied] = useState(false)
  const copy = (): void => {
    void navigator.clipboard
      .writeText(props.text)
      .then(() => {
        setCopied(true)
        window.setTimeout(() => setCopied(false), 1500)
      })
      .catch(() => {})
  }
  return (
    <div className="overflow-hidden rounded-lg border border-border/70 bg-foreground/4">
      <div className="flex items-center justify-between border-b border-border/60 px-3 py-1">
        <span className="font-mono text-ui-xs text-muted-foreground">
          {props.language || 'text'}
        </span>
        <Button type="button" variant="ghost" size="xs" aria-label="Copy code" onClick={copy}>
          {copied ? <Check data-icon="inline-start" /> : <Copy data-icon="inline-start" />}
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
      <pre className="overflow-x-auto px-3 py-2 font-mono text-ui-xs leading-relaxed">
        <code>{props.text}</code>
      </pre>
    </div>
  )
}

function BlockView(props: { readonly block: Block }): ReactNode {
  const { block } = props
  switch (block.kind) {
    case 'heading':
      return (
        <p
          role="heading"
          aria-level={block.level + 2}
          className={cn('font-semibold', block.level === 1 ? 'text-ui-lg' : 'text-ui-sm')}
        >
          <Inlines nodes={block.inline} />
        </p>
      )
    case 'paragraph':
      return (
        <p className="text-pretty break-words">
          <Inlines nodes={block.inline} />
        </p>
      )
    case 'list': {
      const List = block.ordered ? 'ol' : 'ul'
      return (
        <List
          className={cn('flex flex-col gap-1 pl-5', block.ordered ? 'list-decimal' : 'list-disc')}
        >
          {block.items.map((item, index) => (
            <li key={index} className="pl-1 break-words">
              <Inlines nodes={item} />
            </li>
          ))}
        </List>
      )
    }
    case 'quote':
      return (
        <blockquote className="border-l-2 border-border pl-3 text-muted-foreground">
          <Inlines nodes={block.inline} />
        </blockquote>
      )
    case 'code':
      return <CodeBlock language={block.language} text={block.text} />
    case 'rule':
      return <hr className="border-border/70" />
  }
}

/** An agent's reply, as the markdown it wrote: headings, lists, code, links and emphasis. */
export function MarkdownText(props: { readonly source: string }): ReactNode {
  const blocks = parseMarkdown(props.source)
  return (
    <div data-testid="markdown-text" className="flex flex-col gap-2.5 text-ui-sm">
      {blocks.map((block, index) => (
        <BlockView key={index} block={block} />
      ))}
    </div>
  )
}
