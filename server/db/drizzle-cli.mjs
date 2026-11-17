import { URL } from 'node:url'

// Resolve from the server package so either workspace dependency layout works.
await import(new URL('./bin.cjs', import.meta.resolve('drizzle-kit')).href)
