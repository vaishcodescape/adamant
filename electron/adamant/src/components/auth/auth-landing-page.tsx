// Ported from traycer clients/gui-app/src/components/auth/auth-landing-page.tsx (MIT). The
// composition is Traycer's landing: the mark, the welcome, the sign-in lane, on the cinematic
// backdrop. Adamant's differences: its own name, mark and one line of what it does; GitHub
// sign-in through the Adamant API with the code shown inline; the sample session; and the page
// is the window's own full-bleed surface, so it draws the title band it sits under. The launch
// splash and the refused-shell sentences belonged to Traycer's mobile and host shells (dropped).
import '@/styles/auth-arrival.css'
import { type ReactNode } from 'react'
import { BRAND_DARK_GROUND_CLASS, BRAND_DARK_TOKENS_CLASS } from '@/components/auth/brand-surface'
import { BrandMark, PhotoBloom } from '@/components/auth/cinematic-backdrop'
import { SignInControls } from '@/components/auth/sign-in-controls'
import { DRAG_STYLE } from '@/components/layout/header/title-bar-drag'
import { useAppInfoQuery } from '@/hooks/api/use-app'
import { useSession } from '@/hooks/api/use-auth-status'
import { desktopBridge } from '@/lib/api/data-client'
import { cn } from '@/lib/utils'

const SIGN_IN_COLOR_VARS = '[--primary:#f8f7f2] [--primary-foreground:#050505] [--ring:#f8f7f2]'
const SIGN_IN_LANE_CLASS = 'w-[min(100%,31rem)] pt-[clamp(0.35rem,1.2vh,0.8rem)]'

/** The origin without its scheme: `localhost:8787` says where sign-in goes in less room. */
function originLabel(apiUrl: string): string {
  try {
    return new URL(apiUrl).host
  } catch {
    return apiUrl
  }
}

export function AuthLandingPage(): ReactNode {
  const session = useSession()
  const appInfo = useAppInfoQuery()
  const hasDesktopBridge = desktopBridge() !== null
  const apiUrl =
    session.status === 'signed-out' || session.status === 'pending' ? session.apiUrl : null

  return (
    // The one full-bleed surface: `fixed` takes the viewport rather than sitting inside
    // `#root`'s reservation, so the backdrop reaches every edge and the content layer below
    // restores the insets it needs.
    <main
      className={cn(
        'fixed inset-0 isolate flex overflow-hidden text-white',
        BRAND_DARK_GROUND_CLASS,
        BRAND_DARK_TOKENS_CLASS,
      )}
      data-testid="auth-landing-page"
      data-full-bleed-surface
    >
      <PhotoBloom />

      {/* The title band. Nothing is drawn in it; it is what the window is dragged by, and the
          room the macOS traffic lights sit in. A drag region wins over whatever is drawn on top
          of it, so no control may sit in these 40px: the content's top gutter below is never
          less than 4rem. */}
      {hasDesktopBridge ? (
        <div
          aria-hidden="true"
          data-testid="auth-landing-title-band"
          className="absolute inset-x-0 top-0 z-[5] h-10"
          style={DRAG_STYLE}
        />
      ) : null}

      {/* The content layer of a full-bleed surface: the backdrop above is
          meant to run to every edge, and this is not. Each edge takes its own
          gutter or the device inset, whichever is larger - `max()` rather than
          a sum, so a window with no inset renders the layout unchanged. */}
      <section className="relative z-10 mx-auto flex w-full flex-col items-center justify-center pt-[max(clamp(4rem,12vh,8rem),var(--safe-area-inset-top))] pr-[max(clamp(1.5rem,5vw,4.5rem),var(--safe-area-inset-right))] pb-[clamp(5rem,12vh,8rem)] pl-[max(clamp(1.5rem,5vw,4.5rem),var(--safe-area-inset-left))] text-center font-heading">
        <div className="flex w-full max-w-[min(88vw,31rem)] flex-col items-center gap-[clamp(1.2rem,2.8vh,2rem)]">
          <BrandMark className="brand-entrance-mark h-auto w-[clamp(3.75rem,8vw,5.4rem)] drop-shadow-[0_1.5rem_2.5rem_rgba(0,0,0,0.42)]" />
          <div className="brand-entrance-copy flex flex-col items-center gap-2">
            <h1 className="text-[clamp(2rem,5vw,2.75rem)] leading-[clamp(2.25rem,5.5vw,3rem)] font-semibold tracking-tight">
              Welcome to Adamant
            </h1>
            <p className="max-w-[min(88vw,28rem)] font-sans text-ui-sm leading-relaxed text-balance text-white/70">
              Adamant diagnoses a red CI build, proves a fix in a sandbox, and merges its own pull
              request.
            </p>
          </div>
          <div className={cn('brand-entrance-actions', SIGN_IN_COLOR_VARS, SIGN_IN_LANE_CLASS)}>
            <SignInControls />
            {hasDesktopBridge ? null : (
              <p
                className="mt-3 font-sans text-ui-xs leading-relaxed text-balance text-white/55"
                data-testid="auth-landing-preview-note"
              >
                Open the desktop app (pnpm dev) to sign in. This preview runs on sample data.
              </p>
            )}
          </div>
        </div>
      </section>

      {/* Pinned to the bottom edge: where sign-in goes on the left, the build on the right. */}
      <footer className="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex items-center justify-between gap-4 px-[clamp(1.25rem,4vw,4rem)] pb-[max(clamp(1rem,3vh,2rem),var(--safe-area-inset-bottom))] font-mono text-overline text-white/[0.42]">
        <span data-testid="auth-landing-api-origin" className="truncate">
          {apiUrl === null ? '' : originLabel(apiUrl)}
        </span>
        <span className="shrink-0">
          {appInfo.data === undefined ? '' : `v${appInfo.data.version}`}
        </span>
      </footer>
    </main>
  )
}
