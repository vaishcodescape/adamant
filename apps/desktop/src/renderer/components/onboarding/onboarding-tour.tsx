import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { BookOpen, Check, ChevronLeft, ChevronRight, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useOnboardingStore } from '@/stores/onboarding/onboarding-store'

interface TourStep {
  readonly title: string
  readonly description: string
  readonly target?: string
}

const STEPS: readonly TourStep[] = [
  {
    title: 'Welcome to Adamant',
    description:
      'Adamant is your AI coding workspace. This tour shows where to find your repository, ask the agent for help, review its work, and revisit previous runs.',
  },
  {
    title: 'Navigate your workspace',
    description:
      'The navigation strip takes you between Home, repositories, agent work, heals, and other areas of the application.',
    target: 'navigation',
  },
  {
    title: 'Tell the agent what you need',
    description:
      'Describe a bug, failing test, refactor, or question in the composer. Adamant gives the agent a controlled repository snapshot to work from.',
    target: 'composer',
  },
  {
    title: 'Choose how the agent works',
    description:
      'Use the mode controls to switch between regular agent work and healing workflows. The controls in the composer also let you choose agent behavior and permissions.',
    target: 'modes',
  },
  {
    title: 'Choose a workspace',
    description:
      'The workspace row shows which repository or worktree the agent will use. Keeping agent work separate helps protect your current checkout.',
    target: 'workspace',
  },
  {
    title: 'Follow activity and heals',
    description:
      'Current work and previous heals appear here. Open a run to inspect its timeline, changes, validation results, and pull request details.',
    target: 'activity',
  },
  {
    title: 'Replay this introduction anytime',
    description:
      'Use the tutorial button in the bottom-right corner whenever you want a refresher. You can also press Escape or choose Skip tutorial at any point.',
    target: 'tutorial',
  },
]

interface OnboardingTourProps {
  readonly open: boolean
  readonly onClose: () => void
}

interface SpotlightRect {
  readonly top: number
  readonly left: number
  readonly width: number
  readonly height: number
}

export function OnboardingTour(props: OnboardingTourProps): ReactNode {
  const [stepIndex, setStepIndex] = useState(0)
  const [spotlight, setSpotlight] = useState<SpotlightRect | null>(null)
  const step = STEPS[stepIndex]
  const complete = useOnboardingStore((state) => state.complete)

  // Every close goes through here, so a replay starts from the first step.
  const finish = (): void => {
    setStepIndex(0)
    complete()
    props.onClose()
  }

  const targetName = step?.target
  useEffect(() => {
    if (!props.open) return undefined
    const find = (): HTMLElement | null =>
      targetName ? document.querySelector<HTMLElement>(`[data-tour="${targetName}"]`) : null
    // Measuring only: scrolling from here would fire the scroll listener and scroll again.
    const measure = (): void => {
      const target = find()
      if (target === null) {
        setSpotlight(null)
        return
      }
      const rect = target.getBoundingClientRect()
      setSpotlight({ top: rect.top, left: rect.left, width: rect.width, height: rect.height })
    }
    const frame = window.requestAnimationFrame(() => {
      find()?.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' })
      measure()
    })
    window.addEventListener('resize', measure)
    window.addEventListener('scroll', measure, true)
    return () => {
      window.cancelAnimationFrame(frame)
      window.removeEventListener('resize', measure)
      window.removeEventListener('scroll', measure, true)
    }
  }, [props.open, targetName])

  useEffect(() => {
    if (!props.open) return undefined
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        finish()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  })

  const cardStyle = useMemo(() => {
    if (spotlight === null) {
      return { left: '50%', top: '50%', transform: 'translate(-50%, -50%)' }
    }
    const left = Math.min(Math.max(16, spotlight.left), window.innerWidth - 376)
    const below = spotlight.top + spotlight.height + 18
    const top = below + 190 < window.innerHeight ? below : Math.max(16, spotlight.top - 210)
    return { left, top }
  }, [spotlight])

  if (!props.open || step === undefined) return null

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="adamant-tour-title"
      aria-describedby="adamant-tour-description"
      className="fixed inset-0 z-[100]"
    >
      <div
        aria-hidden
        className={spotlight === null ? 'absolute inset-0 bg-black/55' : 'absolute inset-0'}
      />
      {spotlight !== null ? (
        <div
          aria-hidden
          className="pointer-events-auto absolute rounded-lg bg-transparent shadow-[0_0_0_9999px_rgba(0,0,0,0.55)] ring-2 ring-primary ring-offset-2 ring-offset-transparent"
          style={{
            top: spotlight.top - 6,
            left: spotlight.left - 6,
            width: spotlight.width + 12,
            height: spotlight.height + 12,
          }}
        />
      ) : null}
      <div
        className="absolute flex w-[min(22rem,calc(100vw-2rem))] flex-col gap-4 rounded-xl border border-border bg-popover p-5 text-popover-foreground shadow-2xl"
        style={cardStyle}
      >
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-2">
            <span className="flex size-8 items-center justify-center rounded-lg bg-primary/15 text-primary">
              <BookOpen aria-hidden className="size-4" />
            </span>
            <p className="text-ui-xs font-medium tracking-wide text-muted-foreground uppercase">
              Adamant introduction
            </p>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Skip tutorial"
            title="Skip tutorial"
            onClick={finish}
          >
            <X aria-hidden />
          </Button>
        </div>
        <div className="flex flex-col gap-2">
          <h2 id="adamant-tour-title" className="text-lg font-semibold tracking-tight">
            {step.title}
          </h2>
          <p id="adamant-tour-description" className="text-sm leading-6 text-muted-foreground">
            {step.description}
          </p>
        </div>
        <div className="flex items-center justify-between gap-3">
          <p className="text-ui-xs text-muted-foreground">
            {stepIndex + 1} of {STEPS.length}
          </p>
          <div className="flex items-center gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={finish}>
              Skip tutorial
            </Button>
            {stepIndex > 0 ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setStepIndex((index) => index - 1)}
              >
                <ChevronLeft aria-hidden />
                Back
              </Button>
            ) : null}
            <Button
              type="button"
              size="sm"
              onClick={() => {
                if (stepIndex === STEPS.length - 1) finish()
                else setStepIndex((index) => index + 1)
              }}
            >
              {stepIndex === STEPS.length - 1 ? (
                <>
                  Finish
                  <Check aria-hidden />
                </>
              ) : (
                <>
                  Next
                  <ChevronRight aria-hidden />
                </>
              )}
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
