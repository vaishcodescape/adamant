import { createContext, useContext } from 'react'
import { type DataClient, createDemoClient } from './api'

/** The data source for the signed-in session; App provides it. */
export const DataContext = createContext<DataClient>(createDemoClient())

export function useData(): DataClient {
  return useContext(DataContext)
}
