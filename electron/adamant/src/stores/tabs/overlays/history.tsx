import { History } from 'lucide-react'
import { HistorySurface } from '@/components/surfaces/history-surface'
import { resolveHistoryTabIntent } from '@/lib/commands/actions/open-system-tab'
import { isHistoryPath } from '@/stores/tabs/kinds/history'
import { type SystemOverlayModule } from '@/stores/tabs/system-overlay-registry'

export const historyOverlayModule: SystemOverlayModule<'history'> = {
  kind: 'history',
  label: 'History',
  Icon: History,
  renderBody: () => <HistorySurface />,
  promotionIntent: () => resolveHistoryTabIntent(),
  isOverlayPath: (pathname) => isHistoryPath(pathname),
  consumeEscape: () => false,
  prepareForPromotion: () => undefined,
  abandonPromotion: () => undefined,
}
