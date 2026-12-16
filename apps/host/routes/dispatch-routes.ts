/**
 * Named route tables shared between request admission and the relay / local handlers.
 */
export const RELAY_CONTROLS = {
  code: "/api/relay/code", cancelCode: "/api/relay/code/cancel",
  offer: "/api/relay/offer", keep: "/api/relay/offer/keep",
  link: "/api/relay/link", close: "/api/relay/link/close",
  start: "/api/relay/start", stop: "/api/relay/stop", reset: "/api/relay/reset-identity",
  direct: "/api/relay/direct", pairing: "/api/relay/pairing", join: "/api/relay/join",
} as const;

/** The Tailscale changes this PC's own window alone may ask for (dispatch.ts ownWindow): serve Ovis on the tailnet, open the app. */
export const TAILSCALE_CONTROLS = { serve: "/api/access/tailscale/serve", open: "/api/access/tailscale/open" } as const;
