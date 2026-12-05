import { join } from "node:path";
import { zstdStream } from "../shared/terminal-zstd.ts";

interface PtyFrame { pane_id: string; data: string; zstd?: string; flow?: { stream_id: string; offset: number } }

/**
 * The terminal text of each `pty-data` frame one socket receives, as the app reads it: a check that taps the browser's
 * WebSocket sees the wire, where output the app offered to take compressed comes as `zstd` (shared/terminal-zstd.ts).
 * One reader per socket, fed every frame of that socket in order.
 */
export function ptyFrameText(): (frame: PtyFrame) => string {
  const streams = new Map<string, { offset: number; next?: ReturnType<typeof zstdStream> }>();
  return (frame) => {
    const key = `${frame.pane_id}\n${frame.flow?.stream_id ?? ""}`;
    const stream = streams.get(key) ?? { offset: 0 };
    streams.set(key, stream);
    const from = stream.offset;
    stream.offset = frame.flow?.offset ?? from;
    if (frame.zstd === undefined) return frame.data;
    stream.next ??= zstdStream();
    return stream.next(frame.zstd, stream.offset - from);
  };
}

/** A script for `addInitScript` that gives the page `window.ptyFrameText`, the same reader for a tap inside the page. */
export async function ptyFrameTextInPage(): Promise<string> {
  const entry = join(import.meta.dir, "pty-frame-text.page.ts");
  const built = await Bun.build({
    entrypoints: [entry],
    files: { [entry]: `import { ptyFrameText } from "./pty-frame-text.ts";\n(globalThis as { ptyFrameText?: typeof ptyFrameText }).ptyFrameText = ptyFrameText;\n` },
    target: "browser", format: "iife", minify: true,
  });
  if (!built.success || !built.outputs[0]) throw new AggregateError(built.logs, "pty-frame-text did not build for the page");
  return built.outputs[0].text();
}
