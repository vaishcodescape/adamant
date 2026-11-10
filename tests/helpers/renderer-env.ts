import { register } from 'node:module'

register('./renderer-loader.mjs', import.meta.url)

/** Minimal in-memory stand-ins for the browser globals the renderer modules touch. */
export function installBrowserStubs(): void {
  const g = globalThis as Record<string, unknown>
  const mem = new Map<string, string>()
  g.localStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v),
    removeItem: (k: string) => void mem.delete(k),
    clear: () => mem.clear(),
  }
}

/** A document-element stand-in: class list, attributes and style, as far as the applier reads. */
export function installDocumentStub(): { classes: Set<string>; attrs: Map<string, string> } {
  const classes = new Set<string>()
  const attrs = new Map<string, string>()
  const props = new Map<string, string>()
  const documentElement = {
    classList: {
      add: (...names: string[]) => names.forEach((n) => classes.add(n)),
      remove: (...names: string[]) => names.forEach((n) => classes.delete(n)),
      contains: (n: string) => classes.has(n),
    },
    style: {
      colorScheme: '',
      setProperty: (k: string, v: string) => void props.set(k, v),
      removeProperty: (k: string) => void props.delete(k),
      getPropertyValue: (k: string) => props.get(k) ?? '',
    },
    setAttribute: (k: string, v: string) => void attrs.set(k, v),
    getAttribute: (k: string) => attrs.get(k) ?? null,
    toggleAttribute: (k: string, force?: boolean) => {
      if (force) attrs.set(k, '')
      else attrs.delete(k)
    },
  }
  ;(globalThis as Record<string, unknown>).window = { document: { documentElement } }
  return { classes, attrs }
}
