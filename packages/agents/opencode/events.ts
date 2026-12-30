import { createParser } from "eventsource-parser";

/** One parser per OpenCode connection. Ignore heartbeats, unknown SSE fields and broken JSON events. */
export function openCodeEvents(maxChars: number, emit: (value: unknown) => void, overflow: () => void): (chunk: string) => void {
  let stopped = false, first = true;
  const stop = (): void => { if (!stopped) { stopped = true; overflow(); } };
  const parser = createParser({
    maxBufferSize: maxChars,
    onError(error) { if (error.type === "max-buffer-size-exceeded") stop(); },
    onEvent({ data }) {
      if (stopped) return;
      // maxBufferSize only bounds incomplete events between feed calls.
      if (data.length > maxChars) return stop();
      let value: unknown;
      try { value = JSON.parse(data); } catch { return; }
      emit(value);
    },
  });
  return (chunk) => {
    if (stopped || !chunk) return;
    // node:http has already decoded UTF-8, including any leading BOM.
    parser.feed(first && chunk.startsWith("\uFEFF") ? chunk.slice(1) : chunk);
    first = false;
  };
}
