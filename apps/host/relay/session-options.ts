import type { SecureChannel } from "../../../packages/mux/relay-e2ee.ts";
import type { ResumeTable } from "./resume.ts";
import type { MuxClock, WsStream } from "../../../packages/mux/relay-mux-engine.ts";
import type { SessionError } from "../../../packages/mux/relay-mux.ts";
import type { RequestServices, ServerContext } from "../routes/dispatch.ts";
import type { RelaySocketHandlers } from "./virtual-socket.ts";

export interface RelaySessionOptions {
  readonly channel: SecureChannel;
  readonly services: RequestServices;
  /** The server's listening port, resolved after binding (including port: 0). */
  readonly port: number;
  readonly serverId: string;
  readonly serverVersion: string;
  readonly minSupportedClient: string;
  readonly routingOverhead: number;
  readonly maxWireMessageBytes: number;
  readonly clock?: MuxClock;
  readonly dispatch?: RequestServices["dispatch"];
  /** The core's SocketLike handlers. Without either adapter, WS_OPEN is refused. */
  readonly websocket?: RelaySocketHandlers;
  /** Owns the upgrade and socket lifecycle, including stream disposal. Absent adapters refuse WS_OPEN. */
  readonly onWs?: ((stream: WsStream, exchange: RelayWebSocketRequest) => void) | undefined;
  readonly onClose?: (code: SessionError) => void;
  readonly onAuthenticated?: (deviceId: string) => void;
  readonly onChosen?: () => void;
  /**
   * This PC's direct carriers (server/relay/direct.ts), told in AUTH_OK to a phone that offered DIRECT_CARRIER;
   * with `tailnet` (it also offered DIRECT_TAILNET) its Tailscale one too.
   */
  readonly directCarriers?: (tailnet: boolean) => readonly string[];
  /**
   * This PC's Ovis-owned relay hints (preferred regional relay first, global second), told in AUTH_OK to a client
   * that offered RELAY_HINTS (including released v0.5.17 mobile builds) so it migrates off global automatically.
   */
  readonly relayHints?: () => readonly string[] | undefined;
  /**
   * A carrier that came straight to this PC rather than through the relay: devices sign in on it, and
   * nothing pairs, so pairing and its guesses stay on the relay.
   */
  readonly signInOnly?: boolean;
  /**
   * Asked once a pairing on this carrier would make a device new to this PC, before the device is made: true when its
   * relay refuses new client sessions to this PC now (server/relay/link.ts). The session then makes no device and says
   * nothing more: the relay closes the client.
   */
  readonly refuseNewDevice?: () => boolean;
  /** Records per direction under one key once the device's HELLO offered E2EE_REKEY; REKEY_EVERY by default. */
  readonly rekeyEvery?: number;
  /**
   * The resumable sessions of this PC (resume.ts). With it and `resumeKey`, a device that offers E2EE_RESUME and signs
   * in with AUTH keeps its session through a lost carrier for the table's window.
   */
  readonly resumeTable?: ResumeTable;
  /** The split's resume key of `channel`'s handshake: the session owns it and zeroes it. */
  readonly resumeKey?: Uint8Array;
}

export interface RelayWebSocketRequest {
  readonly request: Request;
  readonly context: ServerContext;
  upgrade?: Parameters<ServerContext["upgrade"]>[1];
}
