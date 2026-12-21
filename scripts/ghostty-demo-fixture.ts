/** The demo page's terminal fixture for browser scripts: prints into the attached pane, records what the page sends. */
export interface Frame { type: string; pane_id?: string; data?: string; text?: string; features?: string[] }
export interface GhosttyFixture { inputs: Frame[]; sizes: Frame[]; print(data: string): void; geometry(cols: number, rows: number): void }
interface RulerColumns { latin: number; hangul: number; after: number }
declare global { interface Window { ghosttyFixture: GhosttyFixture; ghosttyRuler?: () => RulerColumns } }

export function installGhosttyFixture(): void {
  const core = new URL(location.href).searchParams.get("server") === "core";
  const first = "\x1b[H\x1b[2JBEFORE-LOAD\r\n";
  const sockets: Array<WebSocket & { push(frame: Record<string, unknown>): void }> = [];
  let pane: string | null = null;
  let featured = false;
  let waiting: (() => void) | null = null;
  const state: GhosttyFixture = {
    inputs: [], sizes: [],
    print: (data) => { for (const socket of sockets) if (pane) socket.push({ type: "pty-data", fixture: "ghostty", pane_id: pane, data }); },
    geometry: (cols, rows) => { for (const socket of sockets) if (pane) socket.push({ type: "pane-geometry", pane_id: pane, cols, rows }); },
  };
  window.ghosttyFixture = state;
  const Demo = window.WebSocket;
  const Recorded = function (url: string | URL, protocols?: string | string[]) {
    const socket = new Demo(url, protocols) as (typeof sockets)[number];
    sockets.push(socket);
    const push = socket.push.bind(socket);
    socket.push = (frame) => {
      if ((frame.type === "snapshot" || frame.type === "features") && Array.isArray(frame.features) && core) {
        push({ ...frame, features: [...(frame.features as string[]), "terminal-history"] });
      } else if (frame.type === "pty-data") {
        if (frame.fixture !== "ghostty") return;
        const { fixture: _, ...output } = frame;
        push(output);
      } else push(frame);
      if (frame.type === "snapshot" || frame.type === "features") {
        featured = true;
        waiting?.();
        waiting = null;
      }
    };
    const send = socket.send.bind(socket);
    socket.send = (raw) => {
      // the app sends JSON text frames; anything else passes through untouched
      if (typeof raw !== "string") { send(raw); return; }
      const frame = JSON.parse(raw) as Frame;
      if (frame.type === "attach" || frame.type === "resize") state.sizes.push(frame);
      if (["input", "keys", "submit"].includes(frame.type)) state.inputs.push(frame);
      send(raw);
      if (frame.type === "attach" && frame.pane_id) {
        pane = frame.pane_id;
        const paint = () => socket.push({ type: "pty-data", fixture: "ghostty", pane_id: frame.pane_id, data: first });
        if (featured) paint();
        else waiting = paint;
      }
    };
    return socket;
  };
  for (const name of ["CONNECTING", "OPEN", "CLOSING", "CLOSED"] as const) Object.defineProperty(Recorded, name, { value: Demo[name] });
  window.WebSocket = Recorded as unknown as typeof WebSocket;
}
