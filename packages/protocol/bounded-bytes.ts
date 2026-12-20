/** Reads a stream up to its byte limit; null means the limit was exceeded. */
export async function readBoundedBytes(
  body: ReadableStream<Uint8Array> | null,
  limit: number,
  onCancelError?: (error: unknown) => void,
): Promise<Uint8Array<ArrayBuffer> | null> {
  if (!body) return new Uint8Array();
  const reader = body.getReader();
  try {
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        try { await reader.cancel(); }
        catch (error) {
          if (!onCancelError) throw error;
          onCancelError(error);
        }
        return null;
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes;
  } finally {
    reader.releaseLock();
  }
}
