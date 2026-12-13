interface DemoFrame {
  readonly type: string;
  readonly pane_id?: string;
  readonly data?: string;
}

interface BenchFixture {
  readonly ready: () => boolean;
  readonly terminal: (data: string, compressed?: { zstd: string; flow: { stream_id: string; offset: number } }) => void;
}

declare global {
  interface Window { renderBenchFixture?: BenchFixture }
}

// Injected after either revision's demo transport, before the app module. Drives the
// normal PTY messages, with no hooks in either renderer.
export function installRenderFixture({ pane }: { readonly pane: string }): void {
  const Demo = window.WebSocket;
  let emit: ((frame: DemoFrame) => void) | undefined;
  const Wrapped = function (url: string | URL, protocols?: string | string[]) {
    const socket = new Demo(url, protocols);
    const push: unknown = Reflect.get(socket, "push");
    if (typeof push !== "function") return socket;
    const send = socket.send.bind(socket);
    socket.send = (raw) => {
      send(raw);
      const frame: DemoFrame = JSON.parse(String(raw));
      if (frame.pane_id !== pane) return;
      if (frame.type === "attach") emit = (message) => push.call(socket, message);
    };
    // The recorded shell replay must not overwrite the controlled burst.
    Reflect.set(socket, "push", (frame: DemoFrame) => {
      if (frame.type !== "pty-data" || frame.pane_id !== pane) push.call(socket, frame);
    });
    return socket;
  };
  Object.assign(Wrapped, { CONNECTING: Demo.CONNECTING, OPEN: Demo.OPEN, CLOSING: Demo.CLOSING, CLOSED: Demo.CLOSED });
  Reflect.set(window, "WebSocket", Wrapped);
  window.renderBenchFixture = {
    ready: () => emit !== undefined,
    terminal: (data, compressed) => emit?.({ type: "pty-data", pane_id: pane, data, ...compressed }),
  };
}

export interface RenderSample {
  readonly paintMs: number;
  readonly longTaskMs: number;
}

// Runs entirely in the page: no Playwright round trips in the timed window.
export async function measureRender({ selector }: { readonly selector: string }): Promise<RenderSample> {
  const fixture = window.renderBenchFixture;
  if (!fixture?.ready()) throw new Error("Demo render fixture is not ready");
  if (!PerformanceObserver.supportedEntryTypes.includes("longtask")) throw new Error("Browser does not report long tasks");

  const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  const show = (marker: string) => [...document.querySelectorAll(selector)].some((node) => node.textContent?.includes(marker));
  const finalMarker = "BENCH-RENDER-END";
  const deadline = performance.now() + 15_000;
  const seen = async (marker: string): Promise<void> => {
    while (!show(marker)) {
      if (performance.now() >= deadline) throw new Error(`The renderer did not show ${marker}`);
      await frame();
    }
    // rAF runs before paint. Give the frame with the marker a chance to present.
    await frame();
  };
  await document.fonts.ready;
  fixture.terminal("\x1b[2J\x1b[HBENCH-READY\r\n");
  await seen("BENCH-READY");
  await frame();

  // Generate the payload outside the measured window. Short lines fit at phone width.
  const terminalChunk = "bench 0123456789 output\r\n".repeat(2_000);
  const entries: PerformanceEntry[] = [];
  const observer = new PerformanceObserver((list) => entries.push(...list.getEntries()));
  observer.observe({ type: "longtask" });
  const started = performance.now();
  let timers: ReturnType<typeof setTimeout>[] = [];
  try {
    timers = Array.from({ length: 48 }, (_, i) => setTimeout(() => {
      fixture.terminal(terminalChunk + (i === 47 ? `${finalMarker}\r\n` : ""));
    }, i * 4));
    await seen(finalMarker);
    const finished = performance.now();
    const longTaskMs = [...entries, ...observer.takeRecords()].reduce((sum, entry) =>
      sum + Math.max(0, Math.min(finished, entry.startTime + entry.duration) - Math.max(started, entry.startTime)), 0);
    return { paintMs: finished - started, longTaskMs };
  } finally {
    for (const timer of timers) clearTimeout(timer);
    observer.disconnect();
  }
}
