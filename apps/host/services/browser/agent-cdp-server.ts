/**
 * Where agents' own DevTools Protocol connections come in (agent-cdp.ts): a WebSocket listener of this server's own on
 * this PC's loopback, 127.0.0.1 at a port the system picks, started for the first control and stopped once the last
 * one ended. It is apart from the server's other listeners, so nothing that reaches those reaches it: not the relay,
 * Tailscale Serve, the LAN listener, nor a hub that forwards another PC's routes. A connection is `ws://127.0.0.1:<port>/cdp/<panel>` with the
 * control's key in KEY_HEADER (ControlCdp), as Playwright's `connectOverCDP(url, { headers })` and chrome-devtools-mcp's
 * `--wsEndpoint` with `--wsHeaders` send it. It is let in from this PC alone, judged as the agent's routes judge a
 * caller (`browser_control_elsewhere`, browser-routes.ts): a loopback peer, no proxy's headers, this PC as its Host,
 * and no Origin, which any page of a site would send.
 */
import type { ServerWebSocket } from "bun";
import { CDP_PATH, KEY_HEADER } from "../../../../packages/protocol/browser-control.ts";
import { BROWSER_PANEL_ID } from "../../../../packages/protocol/browser-panel.ts";
import { jsonResponse } from "../../platform/http.ts";
import { cameThroughProxy, isLoopbackAddress } from "../access/access.ts";
import type { CdpSocket } from "./agent-cdp.ts";
import { BrowserPanelRefused } from "./browser-panels.ts";

/** The largest message a tool may send; screenshots and the page's tree come the other way. */
const MAX_MESSAGE_BYTES = 16 * 1024 * 1024;
/** What may wait for a tool that reads too slowly (a full-page screenshot is a few MB) before its connection is closed. */
const MAX_QUEUED_BYTES = 64 * 1024 * 1024;
/** The close code of a connection the server ends: its control ended, or its tool closed the browser. */
export const CLOSE_ENDED = 4000;

/** One connection, as its control keeps it (BrowserControls.connectCdp). */
export interface CdpConnection {
  handle(text: string): void;
  /** its socket closed */
  closed(): void;
}

/** Opens the connection to a panel's page for whoever holds `key`, or throws the BrowserPanelRefused that says why not. */
export type CdpConnect = (panelId: string, key: string, socket: CdpSocket) => CdpConnection;

interface Connection { ws: ServerWebSocket<Connection> | null; held: CdpConnection | null; ended: string | null }

/** Whether a connection comes from anywhere but this PC itself. */
export const fromElsewhere = (address: string | null, headers: Headers): boolean =>
  address === null || !isLoopbackAddress(address) || cameThroughProxy(headers) || headers.has("origin");

const refusal = (code: string, message: string, status: number): Response => jsonResponse({ error: { code, message } }, status, { "cache-control": "no-store" });

export class AgentCdpServer {
  private server: Bun.Server<Connection> | null = null;
  private stopped = false;

  constructor(private readonly connect: CdpConnect) {}

  /** The address of a panel's page; null where nothing could listen. It listens first, for the first control. */
  url(panelId: string): string | null {
    if (this.stopped) return null;
    try {
      this.server ??= this.listen();
    } catch (error) {
      console.warn(`Agents' DevTools Protocol connections have no listener: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
    return `ws://127.0.0.1:${this.server.port}${CDP_PATH}${panelId}`;
  }

  private listen(): Bun.Server<Connection> {
    return Bun.serve<Connection>({
      hostname: "127.0.0.1", port: 0,
      fetch: (request, server) => this.accept(request, server),
      websocket: {
        maxPayloadLength: MAX_MESSAGE_BYTES, backpressureLimit: MAX_QUEUED_BYTES, closeOnBackpressureLimit: true, perMessageDeflate: false,
        open: (ws) => {
          ws.data.ws = ws;
          if (ws.data.ended !== null) ws.close(CLOSE_ENDED, ws.data.ended);
        },
        message: (ws, message) => ws.data.held?.handle(typeof message === "string" ? message : message.toString("utf8")),
        close: (ws) => {
          const { held } = ws.data;
          ws.data.ws = null;
          ws.data.held = null;
          held?.closed();
        },
      },
    });
  }

  private accept(request: Request, server: Bun.Server<Connection>): Response | undefined {
    const { pathname } = new URL(request.url);
    const panelId = pathname.startsWith(CDP_PATH) ? pathname.slice(CDP_PATH.length) : "";
    if (!BROWSER_PANEL_ID.test(panelId)) return refusal("not_found", "not found", 404);
    if (fromElsewhere(server.requestIP(request)?.address ?? null, request.headers)) {
      const refused = new BrowserPanelRefused("browser_control_elsewhere");
      return refusal(refused.code, refused.message, refused.status);
    }
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") return refusal("websocket_required", "Connect with a WebSocket.", 426);
    const connection: Connection = { ws: null, held: null, ended: null };
    const socket: CdpSocket = {
      send: (text) => { connection.ws?.send(text); },
      close: (reason) => {
        connection.ended ??= reason;
        connection.ws?.close(CLOSE_ENDED, reason);
      },
    };
    let held: CdpConnection;
    try {
      held = this.connect(panelId, request.headers.get(KEY_HEADER) ?? "", socket);
    } catch (error) {
      if (error instanceof BrowserPanelRefused) return refusal(error.code, error.message, error.status);
      throw error;
    }
    connection.held = held;
    if (server.upgrade(request, { data: connection })) return undefined;
    connection.held = null;
    held.closed();
    return refusal("websocket_required", "Connect with a WebSocket.", 426);
  }

  /**
   * Listens no more while no control is left, until the next one asks (url), on a port of its own then. The
   * connections of the controls that ended were closed with them, and are let finish their close.
   */
  idle(): void {
    void this.server?.stop();
    this.server = null;
  }

  /** Closes every connection, and listens no more. */
  stop(): void {
    this.stopped = true;
    void this.server?.stop(true);
    this.server = null;
  }
}
