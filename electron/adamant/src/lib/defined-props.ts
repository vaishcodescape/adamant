/**
 * Adamant's answer to `exactOptionalPropertyTypes` in the ported Traycer components (Traycer
 * compiles without it). Traycer forwards optional props as `prop={value}` with `value` possibly
 * `undefined`; under this flag an optional prop may be absent but not `undefined`. Spreading
 * `{...definedProps({ prop })}` forwards the prop only when it has a value, which is what
 * Traycer's code meant.
 */
export function definedProps<T extends Record<string, unknown>>(
  props: T,
): { [K in keyof T]?: Exclude<T[K], undefined> } {
  const out: { [K in keyof T]?: Exclude<T[K], undefined> } = {}
  for (const key of Object.keys(props) as (keyof T)[]) {
    const value = props[key]
    if (value !== undefined) out[key] = value as Exclude<T[keyof T], undefined>
  }
  return out
}
