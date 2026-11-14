import { type ReactNode } from 'react'
import { useRouterState } from '@tanstack/react-router'
import { HomeComposer } from '@/components/home/composer/home-composer'
import { CurrentHealsSection } from '@/components/home/current-heals-section'
import { HomeHero } from '@/components/home/home-hero'
import { parseSystemTabOverlayView } from '@/lib/system-tab-overlay-search'
import './home-touch-targets.css'

interface HomePageProps {
  /**
   * The workspace control shown under the prompt in Agent mode (the worktree chip), or null
   * to show nothing there.
   */
  readonly workspaceSlot: ReactNode
}

/**
 * The start page: the greeting, the prompt, and the heals that are current. One centred column
 * on the canvas; the page scrolls as a whole once the list outgrows the window.
 */
export function HomePage(props: HomePageProps): ReactNode {
  // Settings and history can open over Home without the route changing. Home is still mounted
  // then, but it is not the surface in front, and the prompt must not pull focus from them.
  const systemModalOpen = useRouterState({
    select: (state) => {
      const overlay = parseSystemTabOverlayView(state.location.search)
      return overlay.settingsOverlay || overlay.historyOverlay
    },
  })

  return (
    <div
      data-home-touch-scope
      data-testid="home-page"
      // `canvas-token-scope`: the page draws on the canvas, so `text-foreground`, `ring-border`
      // and the `bg-foreground/*` tints below resolve against the canvas palette.
      className="canvas-token-scope flex h-full min-h-0 w-full flex-1 flex-col overflow-y-auto bg-canvas text-canvas-foreground"
    >
      {/* The hero holds a fixed share of the window with the greeting at its foot, so the
          prompt starts at the same height however many heals are listed under it. */}
      <section className="mx-auto flex min-h-[40%] w-full max-w-3xl shrink-0 items-end justify-center px-6 pt-10 pb-10">
        <HomeHero />
      </section>
      <div className="mx-auto flex w-full max-w-3xl shrink-0 flex-col px-6 pb-6">
        <HomeComposer workspaceSlot={props.workspaceSlot} active={!systemModalOpen} />
        <CurrentHealsSection />
      </div>
    </div>
  )
}
