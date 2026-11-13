import { useState, type ReactNode } from 'react'
import { useSession } from '@/hooks/api/use-auth-status'

function timeGreeting(hour: number): string {
  if (hour < 5) return 'Burning the midnight oil'
  if (hour < 12) return 'Good morning'
  if (hour < 17) return 'Good afternoon'
  if (hour < 22) return 'Good evening'
  return 'Burning the midnight oil'
}

export function HomeHero(): ReactNode {
  const session = useSession()
  // Read once: a greeting that flips at noon under an open window is a distraction, and the
  // clock is not something a render may read.
  const [greeting] = useState(() => timeGreeting(new Date().getHours()))
  // The profile name, as GitHub or Google wrote it. A login is not split or capitalised.
  const username = session.status === 'signed-in' ? session.user.name : null

  return (
    <div
      data-landing-hero
      className="relative isolate flex flex-col items-center gap-3 text-center"
    >
      <h1 className="text-display font-medium text-foreground">
        {greeting}
        {username === null ? null : `, ${username}`}
      </h1>
      <p className="text-ui text-muted-foreground sm:text-title-sm">What should Adamant fix?</p>
    </div>
  )
}
