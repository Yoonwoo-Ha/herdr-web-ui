import type { ServerWebSocket } from "bun";
import { lstatSync, renameSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { socketHandler } from "../platform/socket-handler.ts";
import { createViewerSelection } from "./codex.ts";
import { CONNECT_MS, launchFolder, PLAIN_PATH, privateFolder, serverSocket, SOCKET_NAME } from "./codex-server-wire.ts";

// A resume can carry the whole conversation. A stalled reader must still have a limit.
const MAX_BYTES = 64 * 1024 * 1024;

/** One launcher child for one TUI. Ovis connects to codex.sock separately and can restart while this pair runs. */
export function runCodexView(dir = process.argv[2]): void {
  if (process.platform === "win32" || !dir) process.exit(1);
  const parent = process.ppid;
  const socket = join(dir, SOCKET_NAME);
  const view = join(dir, "view.sock");
  const starting = join(dir, "view.new");
  if (parent <= 1 || !PLAIN_PATH.test(socket) || !launchFolder(dir) || privateFolder(dir) !== dir
    || !serverSocket(socket) || lstatSync(view, { throwIfNoEntry: false })) process.exit(1);

  const backend = new WebSocket(`ws+unix://${socket}:/`);
  const selection = createViewerSelection(dir);
  let tui: ServerWebSocket | undefined;
  const stop = () => {
    try { selection.close(); } catch { process.exit(1); }
    process.exit(tui ? 0 : 1);
  };
  process.once("SIGTERM", stop);
  process.once("SIGHUP", stop);
  const startup = setTimeout(stop, CONNECT_MS);
  setInterval(() => { if (process.ppid !== parent) stop(); }, 1000);

  backend.onclose = socketHandler(stop, stop);
  backend.onerror = socketHandler(stop, stop);
  backend.onmessage = socketHandler(({ data }: MessageEvent) => {
    if (!tui || typeof data !== "string" || tui.getBufferedAmount() + Buffer.byteLength(data) > MAX_BYTES) return stop();
    selection.response(data);
    if (tui.send(data) === 0) stop();
  }, stop);
  // The launcher starts Codex on view.sock as soon as the file is there, and Codex connects once. bind() makes the file
  // and listen() comes after it, so a connection between the two is refused: view.sock is the socket's name only once it
  // listens. It is also published only when we can forward the first request without a queue.
  backend.onopen = socketHandler(() => {
    process.umask(0o177);
    let claimed = false;
    Bun.serve({
      unix: starting,
      development: false,
      fetch(request, server) {
        if (claimed || request.headers.has("origin")) return new Response(null, { status: 403 });
        if (!server.upgrade(request)) return new Response(null, { status: 400 });
        claimed = true;
      },
      websocket: {
        idleTimeout: 0,
        maxPayloadLength: MAX_BYTES,
        backpressureLimit: MAX_BYTES,
        closeOnBackpressureLimit: true,
        open(client) {
          clearTimeout(startup);
          tui = client;
        },
        message(_client, data) {
          if (typeof data !== "string" || backend.readyState !== WebSocket.OPEN
            || backend.bufferedAmount + Buffer.byteLength(data) > MAX_BYTES) return stop();
          selection.request(data);
          backend.send(data);
        },
        error: stop,
        close: stop,
      },
    });
    // a rename would replace what is there, which bind() refuses
    if (lstatSync(view, { throwIfNoEntry: false })) { unlinkSync(starting); return stop(); }
    renameSync(starting, view);
    const bound = lstatSync(view);
    process.once("exit", () => {
      try {
        const now = lstatSync(view);
        if (now.dev === bound.dev && now.ino === bound.ino && now.ctimeMs === bound.ctimeMs) unlinkSync(view);
      } catch { /* The launcher removes its folder on exit. */ }
    });
  }, stop);
}

if (import.meta.main) runCodexView();
