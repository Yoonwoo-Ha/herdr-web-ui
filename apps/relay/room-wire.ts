/** What the relay room shares on the wire: its version, the idle close, the keepalive and the pass refusal. */
import { RELAY_PASS_REQUIRED } from "../../packages/protocol/relay-pass.ts";
import type { SocketRequest } from "./core.ts";
import { passMode, type PassPolicy } from "./pass.ts";

export const WIRE_VERSION = "1";
export const IDLE_MS = 120_000;
/** On Cloudflare the runtime answers this keepalive itself, without waking the Durable Object. */
export const KEEPALIVE_PING = '{"type":"ping"}';
export const KEEPALIVE_PONG = '{"type":"pong"}';

/** Why a PC socket must close at once for its pass (`enforce` and no pass that holds), or null. */
export function passRefusal(socket: Pick<SocketRequest, "role" | "pass">, policy: PassPolicy | undefined, now: number): string | null {
  if (!policy || socket.role === "client" || passMode(policy, now) !== "enforce") return null;
  return socket.pass?.state === "ok" ? null : socket.pass?.reason ?? RELAY_PASS_REQUIRED;
}
