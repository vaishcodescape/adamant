// Ported from traycer clients/gui-app/src/components/command-palette/palette-cmdk.tsx (MIT). The
// agent, artifact, file and browser sub-page trees belonged to the in-pane opener (dropped:
// canvas, files, diffs, browser). Adamant's sub-pages are flat lists.
/**
 * Shared cmdk list view for the modal command palette: the sub-page.
 * Non-component helpers live in `palette-cmdk-controller.ts`.
 */
import { type ReactNode } from 'react'
import { Badge } from '@/components/ui/badge'
import { CommandEmpty, CommandGroup } from '@/components/ui/command'
import { PaletteItemRow } from '@/components/command-palette/palette-item-row'
import { buildCmdkValue } from '@/components/command-palette/palette-cmdk-controller'
import {
  type CommandContext,
  type CommandItem as CommandItemShape,
  type CommandSubpage,
} from '@/lib/commands/types'

/**
 * A label with a slash dims the directory and keeps the basename. Settings
 * and theme rows have no slash, so they render plain.
 */
function SubpageItemLabel({ label }: { label: string }) {
  const slash = label.lastIndexOf('/')
  if (slash === -1 || label.includes('://')) {
    return <span className="truncate">{label}</span>
  }
  return (
    <span className="flex min-w-0 items-baseline">
      <span className="truncate text-muted-foreground">{label.slice(0, slash + 1)}</span>
      <span className="shrink-0">{label.slice(slash + 1)}</span>
    </span>
  )
}

function RowStatusBadge({ children }: { readonly children: string }) {
  return (
    <Badge variant="muted" className="ml-auto shrink-0 border-border/70 bg-background/60">
      {children}
    </Badge>
  )
}

function FlatSubpageRows(props: {
  readonly items: ReadonlyArray<CommandItemShape>
  readonly onSelect: (item: CommandItemShape) => void
}): ReactNode {
  return props.items.map((item) => (
    <PaletteItemRow
      key={item.id}
      value={buildCmdkValue(item)}
      keywords={[...item.keywords]}
      disabled={item.disabled === true}
      onSelect={() => props.onSelect(item)}
    >
      <SubpageItemLabel label={item.label} />
      {item.statusBadge !== undefined ? <RowStatusBadge>{item.statusBadge}</RowStatusBadge> : null}
    </PaletteItemRow>
  ))
}

interface SubpageViewProps {
  readonly subpage: CommandSubpage
  readonly ctx: CommandContext
  readonly onSelect: (item: CommandItemShape) => void
}

export function SubpageView(props: SubpageViewProps) {
  const { subpage, ctx, onSelect } = props
  const items = subpage.useItems(ctx)
  return (
    <>
      {items.length === 0 ? <CommandEmpty>Nothing available.</CommandEmpty> : null}
      <CommandGroup heading={subpage.title}>
        <FlatSubpageRows items={items} onSelect={onSelect} />
      </CommandGroup>
    </>
  )
}
