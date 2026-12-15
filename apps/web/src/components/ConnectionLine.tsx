import type { DeviceRoute } from "../../../../packages/protocol/access.ts";
import { SEOUL_RELAY } from "../../../../packages/protocol/relay-regions.ts";
import { useT, type Translate } from "../lib/i18n.ts";
import { StatusDot, type StatusDotState } from "./StatusDot.tsx";

export const SLOW_MS = 100;

export type LineState =
  /** `here`: a PC's own device list, where a device connected to another PC of the account is not connected */
  | { readonly kind: "connected"; readonly route: DeviceRoute; readonly relay?: string; readonly rttMs: number | null; readonly here?: true }
  /** a check reached the PC but did not sign in (the phone's list): the PC answers, which is not this device being let in */
  | { readonly kind: "answered"; readonly route: DeviceRoute; readonly relay?: string; readonly rttMs: number | null }
  | { readonly kind: "checking" }
  | { readonly kind: "offline"; readonly text: string };

const GLYPH: Record<LineState["kind"], StatusDotState> = { connected: "ready", answered: "ready", checking: "checking", offline: "offline" };

/** A connection's way in words, for a row and for its node of the connection map: a relay by its place, never by its address. */
export function routeWords(route: DeviceRoute, relay: string | undefined, t: Translate): string {
  return route === "lan" ? t("Same Wi-Fi, direct") : route === "tailscale" ? t("Tailscale, direct") : relay === SEOUL_RELAY ? t("Seoul relay") : t("Through the relay");
}

/**
 * One row's connection: state first, then the way and the round trip, as Tailscale's status reads
 * ("active; direct"). The way is about speed only: every way carries the same end-to-end channel.
 */
export function ConnectionLine({ state, reason = null, word, dot = GLYPH[state.kind] }: { state: LineState; word?: string; dot?: StatusDotState | null; reason?: string | null }) {
  const t = useT();
  return (
    <span className="connection-line flex min-w-0 flex-col" data-connection={state.kind}>
      <span className="connection-status inline-flex items-center gap-1 text-sm text-text-dim">
        {dot && <StatusDot state={dot} size="inline" />}
        {/* one run of text beside the dot, so a narrow row wraps it between words, never inside one */}
        <span className="connection-text min-w-0 break-words">
          {state.kind === "connected" || state.kind === "answered" ? <>
            {word ?? (state.kind === "connected" ? (state.here ? t("Connected to this PC now") : t("Connected")) : t("Answers"))} · {routeWords(state.route, state.relay, t)}
            {state.rttMs !== null && <> · <span className={state.rttMs > SLOW_MS ? "connection-slow font-semibold text-notice" : undefined}>{t("{n} ms", { n: state.rttMs })}</span></>}
          </> : word ?? (state.kind === "checking" ? t("Connecting…") : state.text)}
        </span>
      </span>
      {reason !== null && state.kind === "offline" && <span className="connection-reason text-xs text-text-dim">{reason}</span>}
    </span>
  );
}
