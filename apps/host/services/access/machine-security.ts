import { deviceCookies, isNextApi, tokenCookies } from "./auth.ts";

export function shellQuote(value: string): string { return `'${value.replaceAll("'", "'\\''")}'`; }

export function sameOrigin(request: Request): boolean {
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return false;
  const origin = request.headers.get("origin");
  if (!origin) {
    // No Origin at all. A browser leaves it off its own same-origin GET and HEAD (the PC
    // event stream, an EventSource, can send no header of its own), so a read keeps passing.
    // A browser always attaches one to a state-changing request, so a session or device
    // cookie arriving on one without it is a header that went missing or a non-browser
    // client, not a same-origin page: it is read as cross-site.
    // Two ways it is still admitted, both of which a forged browser request cannot use. A
    // non-browser client can prove itself with a custom mutation header (`x-herdr-machine`, or
    // `x-herdr-update` on the update routes) — a cross-site page cannot send both the victim's
    // cookie and that header without a CORS preflight this server never answers. And two endpoints that touch only the requesting device's
    // own session stay reachable by a cookie-bearing client that can state no origin at all.
    if (["GET", "HEAD", "OPTIONS"].includes(request.method)) return true;
    if (tokenCookies(request).length === 0 && deviceCookies(request).length === 0) return true; // CLI clients
    if (request.headers.get("x-herdr-machine") === "1" || request.headers.get("x-herdr-update") === "1") return true;
    const { pathname } = new URL(request.url);
    return pathname === "/api/auth" || pathname === "/api/push/subscribe";
  }
  try {
    const expected = new URL(request.url);
    // Reverse proxies commonly terminate HTTPS; do not trust arbitrary forwarded hosts.
    // Traefik uses "wss" for a secure WebSocket upgrade, whose browser Origin is still https.
    const proto = request.headers.get("x-forwarded-proto");
    const websocket = request.method === "GET" && (expected.pathname === "/ws" || isNextApi(expected.pathname))
      && request.headers.get("upgrade")?.toLowerCase() === "websocket"
      && request.headers.get("connection")?.split(",").some((part) => part.trim().toLowerCase() === "upgrade");
    if (proto === "https" || (proto === "wss" && websocket)) expected.protocol = "https:";
    return new URL(origin).origin === expected.origin;
  } catch { return false; }
}
export function canSendSecret(request: Request): boolean {
  const url = new URL(request.url);
  return url.protocol === "https:" || request.headers.get("x-forwarded-proto") === "https" || ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
}
