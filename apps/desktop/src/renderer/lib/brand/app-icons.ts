import { type AppIconId } from '@adamant/desktop-contract'

export interface AppIconOption {
  readonly id: AppIconId
  readonly label: string
  /** One line for the picker, saying what the icon looks like. */
  readonly description: string
  /** The preview's URL; a bundled file, so the renderer's image policy allows it. */
  readonly preview: string
}

/** The icons Settings offers, in the order it shows them. The first is the packaged default. */
export const APP_ICON_OPTIONS: ReadonlyArray<AppIconOption> = [
  {
    id: 'steel',
    label: 'Steel',
    description: 'White to steel blades on graphite. The default.',
    preview: new URL('../../assets/app-icons/steel.png', import.meta.url).href,
  },
  {
    id: 'aurora',
    label: 'Aurora',
    description: 'Dusk light fanning down behind white blades.',
    preview: new URL('../../assets/app-icons/aurora.png', import.meta.url).href,
  },
  {
    id: 'chrome',
    label: 'Chrome',
    description: 'Dark blades on brushed metal.',
    preview: new URL('../../assets/app-icons/chrome.png', import.meta.url).href,
  },
  {
    id: 'neon',
    label: 'Neon',
    description: 'The blades in electric-blue outline on black.',
    preview: new URL('../../assets/app-icons/neon.png', import.meta.url).href,
  },
  {
    id: 'starburst',
    label: 'Starburst',
    description: 'A burst of light behind white blades.',
    preview: new URL('../../assets/app-icons/starburst.png', import.meta.url).href,
  },
  {
    id: 'mono',
    label: 'Mono',
    description: 'White on black, nothing else.',
    preview: new URL('../../assets/app-icons/mono.png', import.meta.url).href,
  },
]
