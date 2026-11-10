import { useMemo } from 'react'
import {
  createDemoClient,
  createLiveClient,
  desktopBridge,
  type DataClient,
  type DataSource,
} from '@/lib/api/data-client'
import { useDataSource } from '@/hooks/api/use-auth-status'

const demoClient = createDemoClient()

export function dataClientFor(source: DataSource): DataClient {
  const bridge = desktopBridge()
  return source === 'live' && bridge ? createLiveClient(bridge) : demoClient
}

/** The client for the current session, or null while nobody is signed in. */
export function useDataClient(): DataClient | null {
  const source = useDataSource()
  return useMemo(() => (source === null ? null : dataClientFor(source)), [source])
}
