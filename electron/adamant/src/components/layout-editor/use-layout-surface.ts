function noRef(_node: HTMLElement | null): void {}

export function useLayoutSurface(_surface: string): (node: HTMLElement | null) => void {
  return noRef
}
