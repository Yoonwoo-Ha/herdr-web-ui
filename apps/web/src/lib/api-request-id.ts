import { isMachinePath } from "../../../../packages/protocol/machines.ts";
import type { OvisTransport } from "@ovis/sdk/host";
import { countRequest } from "./featureUse.ts";
import { getTransport, type Transport } from "../../../../next/bridge/lib/transport.ts";

/** Scope request metadata to the current server. Native and relay pages both change transports at runtime. */
function request(page: Transport, url: string, init?: RequestInit): Promise<Response> {
  const origin = typeof location === "undefined" ? "http://localhost" : location.origin;
  const target = new URL(url, origin);
  if (target.origin !== origin || !target.pathname.startsWith("/api/")) return page.fetch(url, init);
  // Connection diagnostics have their own trace ID and a fixed, minimal header set.
  if (target.pathname === "/api/connection-diagnostics") return page.fetch(url, init);
  const headers = new Headers(init?.headers);
  if (isMachinePath(target.pathname) && !headers.has("x-herdr-machine")) headers.set("x-herdr-machine", "1");
  // the host also tells a window's read by it from an agent's, while a person holds an agent's page (browser-routes.ts)
  if (!headers.has("x-request-id")) {
    // getRandomValues works on plain-HTTP LAN origins too; randomUUID does not.
    const hex = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte, index) => {
      const value = index === 6 ? (byte & 15) | 64 : index === 8 ? (byte & 63) | 128 : byte;
      return value.toString(16).padStart(2, "0");
    }).join("");
    headers.set("x-request-id", `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`);
  }
  const answer = page.fetch(url, { ...init, headers });
  void Promise.resolve(answer).then(({ ok }) => countRequest(init?.method, target.pathname, ok)).catch(() => {});
  return answer;
}

export function createWebOvisTransport(transport?: Transport): OvisTransport {
  const page = () => transport ?? getTransport();
  return {
    fetch: (path, init) => request(page(), path, init),
    openSocket: path => page().openSocket(path),
    openEventSource: path => page().openEventSource(path),
  };
}
