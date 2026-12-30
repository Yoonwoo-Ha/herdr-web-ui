/** Stream a JSON object padded with spaces so the reader must enforce its byte limit across chunks. */
export function padded(value: unknown, total: number): { stream: ReadableStream<Uint8Array>; cancelled: Promise<void> } {
  const json = JSON.stringify(value);
  const space = new Uint8Array(64 * 1024).fill(0x20);
  const cancelled = Promise.withResolvers<void>();
  let left = total - json.length;
  let opened = false;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (!opened) { opened = true; controller.enqueue(new TextEncoder().encode(json.slice(0, 1))); return; }
      if (left > 0) { const size = Math.min(left, space.length); left -= size; controller.enqueue(space.slice(0, size)); return; }
      controller.enqueue(new TextEncoder().encode(json.slice(1)));
      controller.close();
    },
    cancel() { cancelled.resolve(); },
  });
  return { stream, cancelled: cancelled.promise };
}

export async function within<T>(event: Promise<T>, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([event, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(what)), 5000); })]); }
  finally { clearTimeout(timer); }
}
