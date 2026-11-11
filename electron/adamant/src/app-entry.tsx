import './index.css'
// Imported for their module-load side effects, before the first render: the applier writes the
// theme's tokens on <html>, and the overlay bridge sets `.wco` so the title band's insets are
// right on the first frame.
import '@/lib/theme-applier'
import '@/lib/window-controls-overlay'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'
import { ChromeColorsBridge } from '@/components/root/chrome-colors-bridge'
import { Toaster } from '@/components/ui/sonner'
import { TooltipProvider } from '@/components/ui/tooltip'
import { queryClient } from '@/lib/query-client'
import { ThemeProvider } from '@/providers/theme-provider'
import { createAppRouter } from '@/router'

export function mountApp(): void {
  const container = document.getElementById('root')
  if (!container) throw new Error('Renderer root element #root is missing from index.html')
  const router = createAppRouter()
  createRoot(container).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <ThemeProvider>
          <TooltipProvider>
            <RouterProvider router={router} />
            <Toaster />
            <ChromeColorsBridge />
          </TooltipProvider>
        </ThemeProvider>
      </QueryClientProvider>
    </StrictMode>,
  )
}
