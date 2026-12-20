/**
 * The app's window opens the account's other PCs itself, through the Ovis relay, with the key its own sign-in registered.
 * Its server's policy may admit no relay, so this window's own session adds Ovis's relays to `connect-src` of that
 * server's pages, and `blob:` to `media-src` and `frame-src` for the files fetched over the relay
 * (packages/protocol/web-policy.ts, SHELL_SOURCES). The server's header is left as it is for any browser, LAN device or
 * Portal window, and a self-hosted relay is not added: only the relays named here.
 */
import { GLOBAL_RELAY, REGIONAL_RELAYS } from "../../../packages/protocol/relay-regions.ts";

/** Ovis's relays, and the one OVIS_RELAY_URL names (a staging app's), when it is a wss origin. */
export function desktopRelays(env: Record<string, string | undefined>): string[] {
  let own: string | null = null;
  try {
    const url = new URL(env["OVIS_RELAY_URL"] ?? "");
    if (url.protocol === "wss:" && url.pathname === "/" && !url.search && !url.hash && !url.username && !url.password) own = url.origin;
  } catch { own = null; }
  return [...new Set([GLOBAL_RELAY, ...REGIONAL_RELAYS, ...(own === null ? [] : [own])])];
}

const WIDENED: Readonly<Record<string, (relays: readonly string[]) => readonly string[]>> = {
  "connect-src": (relays) => relays,
  "media-src": () => ["blob:"],
  "frame-src": () => ["blob:"],
};

/**
 * `policy` with `relays` admitted to connect-src and blob: to media-src and frame-src; every other directive as it is.
 * A header may carry several policies, joined by commas (apps/host/routes/machine-api.ts adds the render policy so): each is
 * widened on its own, and only where it names such a directive.
 */
export function withRelays(policy: string, relays: readonly string[]): string {
  return policy.split(",").map((one) => widenOne(one, relays)).join(", ");
}

function widenOne(policy: string, relays: readonly string[]): string {
  return policy.split(";").map((part) => part.trim()).filter((part) => part !== "").map((directive) => {
    const [name, ...sources] = directive.split(/\s+/);
    const added = name === undefined ? undefined : WIDENED[name.toLowerCase()];
    if (added === undefined) return directive;
    return [name, ...new Set([...sources, ...added(relays)])].join(" ");
  }).join("; ");
}

/** A response's headers with its Content-Security-Policy widened (withRelays), whatever case the header's name has. */
export function widenedHeaders(headers: Record<string, string[]>, relays: readonly string[]): Record<string, string[]> {
  return Object.fromEntries(Object.entries(headers).map(([name, values]) =>
    [name, name.toLowerCase() === "content-security-policy" ? values.map((value) => withRelays(value, relays)) : values]));
}

/** Whether a frame is the app's server page: a top frame whose real origin is the server's and whose address is on it. */
export function serverFrame(frame: { parent: unknown; origin: string; url: string } | null | undefined, server: string | null): boolean {
  if (frame == null || frame.parent !== null || server === null || frame.origin !== server) return false;
  try {
    return new URL(frame.url).origin === server;
  } catch {
    return false;
  }
}
