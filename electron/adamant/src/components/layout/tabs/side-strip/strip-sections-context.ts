// Ported from traycer clients/gui-app/src/components/layout/tabs/side-strip/strip-sections-context.ts (MIT)
import { createContext } from 'react'
import { type StripSectionGroup } from './strip-sections'

/** The strip's sections, as `StripSectionsScope` reads them once for its rows. */
export const StripSectionsContext = createContext<ReadonlyArray<StripSectionGroup>>([])
