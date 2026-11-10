// Ported from traycer clients/gui-app/src/components/ui/progress-toast-icon.tsx (MIT)
import { AgentSpinningDots } from '@/components/ui/agent-spinning-dots'

export function ProgressToastIcon() {
  return <AgentSpinningDots testId={undefined} variant="orbit" className="size-4" />
}
