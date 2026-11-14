/**
 * The largest piece of input sent to main in one message. Main refuses anything over 65,536
 * characters, so a large paste is cut into pieces well under that.
 */
export const INPUT_CHUNK_LENGTH = 16_384

const isHighSurrogate = (code: number): boolean => code >= 0xd800 && code <= 0xdbff

/** Cuts input into pieces of at most `size`, never between the two halves of one character. */
export function chunkInput(data: string, size: number): string[] {
  if (data.length <= size) return data.length > 0 ? [data] : []
  const chunks: string[] = []
  let start = 0
  while (start < data.length) {
    let end = Math.min(start + size, data.length)
    if (end < data.length && isHighSurrogate(data.charCodeAt(end - 1))) {
      // Leave the pair for the next piece, unless the piece would then be empty.
      end += end - start > 1 ? -1 : 1
    }
    chunks.push(data.slice(start, end))
    start = end
  }
  return chunks
}
