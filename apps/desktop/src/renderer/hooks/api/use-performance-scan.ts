import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { type PerformanceScan } from '@adamant/desktop-contract'
import { bridgeMessage, desktopBridge } from '@/lib/api/data-client'

const scanKey = (folderPath: string | null) => ['performance-scan', folderPath ?? ''] as const

function requireBridge() {
  const bridge = desktopBridge()
  if (!bridge) throw new Error('Performance scans run in the desktop app.')
  return bridge
}

async function fromMain<T>(promise: Promise<T>, fallback: string): Promise<T> {
  try {
    return await promise
  } catch (error) {
    throw new Error(bridgeMessage(error, fallback), { cause: error })
  }
}

/** A folder's latest scan; asked again every few seconds while one is running. */
export function usePerformanceScanQuery(folderPath: string | null) {
  return useQuery<PerformanceScan>({
    queryKey: scanKey(folderPath),
    queryFn: () =>
      fromMain(
        requireBridge().getPerformanceScan(folderPath ?? ''),
        'The performance scan could not be read.',
      ),
    enabled: folderPath !== null && desktopBridge() !== null,
    refetchInterval: (query) => (query.state.data?.state === 'running' ? 4000 : false),
    staleTime: 30_000,
    retry: false,
  })
}

export function usePerformanceScanAction(folderPath: string | null, action: 'start' | 'cancel') {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => {
      if (folderPath === null) throw new Error('There is no clone to scan.')
      const bridge = requireBridge()
      return fromMain(
        action === 'start'
          ? bridge.startPerformanceScan(folderPath)
          : bridge.cancelPerformanceScan(folderPath),
        action === 'start' ? 'The scan could not start.' : 'The scan could not be stopped.',
      )
    },
    onSuccess: (scan) => queryClient.setQueryData(scanKey(folderPath), scan),
  })
}
