import {
  AppearanceFontRows,
  AppearanceMotionRows,
} from '@/components/settings/themes/appearance-details'
import { APPEARANCE } from '@/components/settings/panels/appearance-settings.definitions'
import { useRef, useState, type ReactNode } from 'react'
import { AppWindow, Palette, SquareTerminal, Type, type LucideIcon } from 'lucide-react'
import { Tabs as TabsPrimitive } from 'radix-ui'
import { SettingsPanelShell } from '@/components/settings/settings-panel-shell'
import { SettingsRow } from '@/components/settings/settings-row'
import { SettingsGroup } from '@/components/settings/settings-group'
import {
  SettingsDetailHeader,
  SettingsMasterDetail,
  SettingsMasterSelect,
} from '@/components/settings/settings-master-detail'
import {
  SETTINGS_AREA_BODY_PROPS,
  useSettingsAnchorArea,
  useSettingsAreaStartsAtTop,
} from '@/components/settings/settings-master-detail-area'
import { settingsRailRowClassName } from '@/components/settings/settings-rail-row'
import { useSettingsDensity } from '@/providers/settings-density-context'
import { SettingsNumberInput } from '@/components/settings/controls/settings-number-input'
import { NullableFontSizeInput } from '@/components/settings/controls/nullable-font-size-input'
import { AppIconPicker } from '@/components/settings/controls/app-icon-picker'
import { FALLBACK_FONTS, FontPicker } from '@/components/settings/controls/font-picker'
import { ThemeGallery } from '@/components/settings/themes/theme-gallery'
import { TerminalCursorStylePicker } from '@/components/settings/controls/terminal-cursor-style-picker'
import { useIsMobileViewport } from '@/hooks/ui/use-mobile-viewport'
import { Switch } from '@/components/ui/switch'
import {
  useSettingsStore,
  DEFAULT_UI_FONT_SIZE,
  DEFAULT_CODE_FONT_SIZE,
  type TerminalCursorStyle,
} from '@/stores/settings/settings-store'
import { cn } from '@/lib/utils'
import { useEffectiveTerminalFont } from '@/hooks/settings/use-effective-terminal-font'

/**
 * The page's areas, in the order the rail lists them. Each is one group of the
 * page's definitions, so its label and its search anchor come from there, and
 * a search result finds its area by the group its row sits in.
 */
type AppearanceAreaId = 'themes' | 'interface' | 'typography' | 'terminal'

interface AppearanceArea {
  readonly id: AppearanceAreaId
  readonly icon: LucideIcon
  readonly description: string
}

const APPEARANCE_AREAS: ReadonlyArray<AppearanceArea> = [
  {
    id: 'themes',
    icon: Palette,
    description: 'Light and dark themes, and which one is in use.',
  },
  {
    id: 'interface',
    icon: AppWindow,
    description: 'The pointer cursor, motion and contrast across the app.',
  },
  {
    id: 'typography',
    icon: Type,
    description: 'Fonts and sizes for the interface, code and prompts.',
  },
  {
    id: 'terminal',
    icon: SquareTerminal,
    description: "The terminal's font and cursor.",
  },
]

function appearanceAreaLabel(id: AppearanceAreaId): string {
  return APPEARANCE.definitions[id].label
}

/**
 * The area a settings-search anchor lives in, or `null` for one that is not
 * this page's.
 */
function appearanceAreaForId(id: string): AppearanceAreaId | null {
  return APPEARANCE_AREAS.find((area) => area.id === id)?.id ?? null
}

function appearanceAreaForAnchor(anchor: string): AppearanceAreaId | null {
  const definition = Object.values(APPEARANCE.definitions).find((entry) => entry.anchor === anchor)
  if (definition === undefined) return null
  const groupKey = definition.kind === 'row' ? definition.group : definition.key
  return groupKey === null ? null : appearanceAreaForId(groupKey)
}

/**
 * Appearance, one area at a time, in the master-detail layout Settings ▸
 * Providers and Settings ▸ Layout use: a rail of areas beside the picked one
 * from `md` up, a select above it below `md`.
 *
 * The page was one scroll of nine titled groups. It is the long page of the
 * Application group - thirty rows - so the rail lets a person go to the one
 * area they came to change.
 *
 * The areas are a vertical tab list, so the arrow keys walk them. Every area
 * stays mounted, hidden while another is picked (`forceMount` makes Radix drop
 * its own `hidden`, so it is passed here): a settings-search result picks its
 * area and then looks for its row, and Radix would mount a picked area's
 * children a commit after the pick.
 */
export function AppearanceSettingsPanel() {
  const isMobile = useIsMobileViewport()
  const [area, setArea] = useState<AppearanceAreaId>('themes')
  const rootRef = useRef<HTMLDivElement | null>(null)

  useSettingsAnchorArea('appearance', appearanceAreaForAnchor, setArea)
  useSettingsAreaStartsAtTop(rootRef, area)

  return (
    <SettingsPanelShell
      title={APPEARANCE.page.label}
      description={APPEARANCE.page.description}
      // Desktop only, as on Providers and Layout: the card fills the settings
      // pane and the picked area's body owns the scroll. A phone has one
      // scroll container already, so there the card is sized by its contents.
      fillHeight={!isMobile}
    >
      <TabsPrimitive.Root
        ref={rootRef}
        value={area}
        onValueChange={(value) => {
          const next = appearanceAreaForId(value)
          if (next !== null) setArea(next)
        }}
        orientation="vertical"
        className="flex flex-col md:h-full md:min-h-0"
      >
        <SettingsMasterDetail
          railLabel="Appearance areas"
          mobileSelect={
            <SettingsMasterSelect
              label="Appearance area"
              value={area}
              options={APPEARANCE_AREAS.map((entry) => ({
                value: entry.id,
                label: appearanceAreaLabel(entry.id),
                icon: <entry.icon className="size-4 shrink-0" />,
                trailing: null,
              }))}
              onSelect={setArea}
            />
          }
          rail={
            <TabsPrimitive.List
              aria-label="Appearance areas"
              // Shrinks and scrolls in a short pane, as Providers' list does,
              // so the last areas are never clipped by the card.
              className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto p-2"
            >
              {APPEARANCE_AREAS.map((entry) => (
                <TabsPrimitive.Trigger
                  key={entry.id}
                  value={entry.id}
                  className={settingsRailRowClassName(area === entry.id)}
                >
                  <entry.icon className="size-4 shrink-0" />
                  <span className="min-w-0 flex-1 truncate">{appearanceAreaLabel(entry.id)}</span>
                </TabsPrimitive.Trigger>
              ))}
            </TabsPrimitive.List>
          }
        >
          {APPEARANCE_AREAS.map((entry) => (
            <TabsPrimitive.Content
              key={entry.id}
              value={entry.id}
              forceMount
              hidden={area !== entry.id}
              // Named by its area rather than by the rail's trigger, which a
              // phone does not draw.
              aria-labelledby={undefined}
              aria-label={appearanceAreaLabel(entry.id)}
              className="flex flex-1 flex-col outline-none md:min-h-0"
            >
              <div className="border-b border-border/60 pb-4">
                <SettingsDetailHeader
                  title={appearanceAreaLabel(entry.id)}
                  badge={null}
                  description={entry.description}
                  footer={null}
                  action={null}
                />
              </div>
              {/* From `md` up the scroll owner, so the rail and the area's
              header stay put. A container too: the theme tiles and the
              terminal preview lay themselves out by the width of this pane,
              not of the window. */}
              <div
                {...SETTINGS_AREA_BODY_PROPS}
                className="@container -mx-5 flex flex-col gap-4 px-5 pt-4 pb-5 md:min-h-0 md:flex-1 md:overflow-y-auto"
              >
                <AppearanceAreaBody area={entry.id} />
              </div>
            </TabsPrimitive.Content>
          ))}
        </SettingsMasterDetail>
      </TabsPrimitive.Root>
    </SettingsPanelShell>
  )
}

/**
 * One area's rows. The area's header already names it, so no group here draws
 * its own title.
 */
function AppearanceAreaBody(props: { readonly area: AppearanceAreaId }): ReactNode {
  switch (props.area) {
    case 'themes':
      return <ThemeGallery extraRows={<AppIconRow />} />
    case 'interface':
      return <InterfaceArea />
    case 'typography':
      return <TypographyArea />
    case 'terminal':
      return <TerminalArea />
  }
}

/**
 * The app icon, in the Themes card under the two theme rows. The picker is a grid of tiles, so
 * it takes the row's full-width line under the label instead of the control's corner.
 */
function AppIconRow(): ReactNode {
  return (
    <SettingsRow row={APPEARANCE.definitions.appIcon} control={null} details={<AppIconPicker />} />
  )
}

function InterfaceArea(): ReactNode {
  const pointerCursors = useSettingsStore((state) => state.pointerCursors)
  const setPointerCursors = useSettingsStore((state) => state.setPointerCursors)
  return (
    <SettingsGroup
      group={APPEARANCE.definitions.interface}
      showTitle={false}
      tone="default"
      dataTestId={undefined}
      fill={false}
    >
      <SettingsRow
        row={APPEARANCE.definitions.pointerCursors}
        control={
          <Switch
            checked={pointerCursors}
            onCheckedChange={setPointerCursors}
            aria-label="Show a hand cursor over clickable controls"
          />
        }
      />
      <AppearanceMotionRows />
    </SettingsGroup>
  )
}

function TypographyArea(): ReactNode {
  const uiFontSize = useSettingsStore((state) => state.uiFontSize)
  const setUiFontSize = useSettingsStore((state) => state.setUiFontSize)
  const codeFontSize = useSettingsStore((state) => state.codeFontSize)
  const setCodeFontSize = useSettingsStore((state) => state.setCodeFontSize)
  const uiFontFamily = useSettingsStore((state) => state.uiFontFamily)
  const setUiFontFamily = useSettingsStore((state) => state.setUiFontFamily)
  const codeFontFamily = useSettingsStore((state) => state.codeFontFamily)
  const setCodeFontFamily = useSettingsStore((state) => state.setCodeFontFamily)
  return (
    <SettingsGroup
      group={APPEARANCE.definitions.typography}
      showTitle={false}
      tone="default"
      dataTestId={undefined}
      fill={false}
    >
      <SettingsRow
        row={APPEARANCE.definitions.uiFont}
        control={
          <div className="flex flex-col items-end gap-2">
            <FontPicker
              value={uiFontFamily}
              onChange={setUiFontFamily}
              options={FALLBACK_FONTS}
              defaultLabel="Figtree (Default)"
              resetTooltip="Reset to default"
              ariaLabel="Interface font"
            />
            <SettingsNumberInput
              value={uiFontSize}
              onChange={setUiFontSize}
              min={10}
              max={20}
              unit="px"
              ariaLabel="Interface font size"
              defaultValue={DEFAULT_UI_FONT_SIZE}
              resetTooltip="Reset to default"
            />
          </div>
        }
      />
      <SettingsRow
        row={APPEARANCE.definitions.codeFont}
        control={
          <div className="flex flex-col items-end gap-2">
            <FontPicker
              value={codeFontFamily}
              onChange={setCodeFontFamily}
              options={FALLBACK_FONTS}
              defaultLabel="System Default"
              resetTooltip="Reset to default"
              ariaLabel="Code font"
            />
            <SettingsNumberInput
              value={codeFontSize}
              onChange={setCodeFontSize}
              min={10}
              max={24}
              unit="px"
              ariaLabel="Code font size"
              defaultValue={DEFAULT_CODE_FONT_SIZE}
              resetTooltip="Reset to default"
            />
          </div>
        }
      />
      <AppearanceFontRows />
    </SettingsGroup>
  )
}

function TerminalArea(): ReactNode {
  const codeFontSize = useSettingsStore((state) => state.codeFontSize)
  const terminalFontFamily = useSettingsStore((state) => state.terminalFontFamily)
  const setTerminalFontFamily = useSettingsStore((state) => state.setTerminalFontFamily)
  const terminalFontSize = useSettingsStore((state) => state.terminalFontSize)
  const setTerminalFontSize = useSettingsStore((state) => state.setTerminalFontSize)
  const terminalCursorStyle = useSettingsStore((state) => state.terminalCursorStyle)
  const setTerminalCursorStyle = useSettingsStore((state) => state.setTerminalCursorStyle)
  const terminalCursorBlink = useSettingsStore((state) => state.terminalCursorBlink)
  const setTerminalCursorBlink = useSettingsStore((state) => state.setTerminalCursorBlink)
  const compact = useSettingsDensity() === 'compact'
  return (
    <SettingsGroup
      group={APPEARANCE.definitions.terminal}
      showTitle={false}
      tone="default"
      dataTestId={undefined}
      fill={false}
    >
      <div className="@container">
        <div className="grid grid-cols-1 @min-[32rem]:grid-cols-[7fr_5fr]">
          <div className="flex flex-col">
            <SettingsRow
              row={APPEARANCE.definitions.terminalFont}
              control={
                <div className="flex flex-col items-end gap-2">
                  <FontPicker
                    value={terminalFontFamily}
                    onChange={setTerminalFontFamily}
                    options={FALLBACK_FONTS}
                    defaultLabel="Same as code font"
                    resetTooltip="Use code font"
                    ariaLabel="Terminal font"
                  />
                  <NullableFontSizeInput
                    value={terminalFontSize}
                    followValue={codeFontSize}
                    onChange={setTerminalFontSize}
                    min={10}
                    max={24}
                    ariaLabel="Terminal font size"
                    resetTooltip="Follow code size"
                  />
                </div>
              }
            />
            <SettingsRow
              row={APPEARANCE.definitions.terminalCursor}
              control={
                <TerminalCursorStylePicker
                  value={terminalCursorStyle}
                  onChange={setTerminalCursorStyle}
                />
              }
            />
            <SettingsRow
              row={APPEARANCE.definitions.blinkCursor}
              control={
                <Switch
                  checked={terminalCursorBlink}
                  onCheckedChange={setTerminalCursorBlink}
                  aria-label="Blink terminal cursor"
                />
              }
            />
          </div>
          <div
            className={cn(
              'flex items-center border-t border-border/40 @min-[32rem]:border-t-0 @min-[32rem]:border-l',
              compact ? 'p-3.5' : 'p-4',
            )}
          >
            <TerminalPreview />
          </div>
        </div>
      </div>
    </SettingsGroup>
  )
}

/**
 * Pure-CSS-var preview of the active terminal palette. Renders no xterm
 * instance - the fake prompt + ANSI-colored output reads `--term-ansi-*`
 * directly so the cascade re-paints in lockstep with the Preset picker
 * above. Decorative; `aria-hidden` because the surrounding rows already
 * convey the same information textually. Font family/size are applied
 * inline rather than through the `font-mono`/`text-code-sm` utilities,
 * which track the Code font - this preview must reflect the effective
 * TERMINAL font, which `useEffectiveTerminalFont` resolves.
 */
function TerminalPreview() {
  const cursorStyle = useSettingsStore((state) => state.terminalCursorStyle)
  const cursorBlink = useSettingsStore((state) => state.terminalCursorBlink)
  const terminalFont = useEffectiveTerminalFont()
  return (
    <div
      className="w-full overflow-hidden rounded-md border border-border bg-background text-foreground"
      style={{
        fontFamily: terminalFont.fontFamily,
        fontSize: `${terminalFont.fontSize}px`,
      }}
      aria-hidden="true"
    >
      <div className="flex items-center gap-1.5 border-b border-border bg-foreground/8 px-3 py-1.5">
        <span className="size-2.5 rounded-full bg-[var(--term-ansi-red)]" />
        <span className="size-2.5 rounded-full bg-[var(--term-ansi-yellow)]" />
        <span className="size-2.5 rounded-full bg-[var(--term-ansi-green)]" />
        <span className="ml-2 text-ui-xs text-muted-foreground">terminal</span>
      </div>
      <div className="space-y-0.5 px-3 py-2 leading-snug">
        <div>
          <span className="text-[var(--term-ansi-green)]">$</span> <span>git status</span>
        </div>
        <div className="text-[var(--term-ansi-cyan)]">On branch main</div>
        <div>Changes to be committed:</div>
        <div className="text-[var(--term-ansi-green)]">{'  modified: src/index.css'}</div>
        <div className="text-[var(--term-ansi-red)]">{'  deleted:  legacy/old.ts'}</div>
        <div className="text-[var(--term-ansi-yellow)]">{'  untracked: foo.txt'}</div>
        <div>
          <span className="text-[var(--term-ansi-green)]">$</span>{' '}
          <PreviewCursor style={cursorStyle} blink={cursorBlink} />
        </div>
      </div>
    </div>
  )
}

// Live cursor glyph for the preview - mirrors the chosen shape/blink so the
// setting is tangible without spinning up an xterm instance. The lit rect uses
// the terminal foreground token so it tracks the active theme.
const PREVIEW_CURSOR_SHAPE_CLASS: Record<TerminalCursorStyle, string> = {
  block: 'inset-0',
  bar: 'top-0 bottom-0 left-0 w-[2px]',
  underline: 'right-0 bottom-0 left-0 h-[2px]',
}

function PreviewCursor(props: { style: TerminalCursorStyle; blink: boolean }) {
  return (
    <span className="relative inline-block h-[1.1em] w-[0.6ch] align-text-bottom">
      <span
        className={cn(
          'absolute bg-foreground',
          PREVIEW_CURSOR_SHAPE_CLASS[props.style],
          props.blink && 'motion-safe:animate-caret-blink',
        )}
      />
    </span>
  )
}
