import { createRootRouteWithContext } from '@tanstack/react-router'
import { RootComponent } from '@/components/root/root-component'
import { systemTabOverlaySearchSchema } from '@/lib/system-tab-overlay-search'
import { type AppRouterContext } from '@/router'

export const Route = createRootRouteWithContext<AppRouterContext>()({
  validateSearch: (raw) => systemTabOverlaySearchSchema.parse(raw),
  component: RootComponent,
})
