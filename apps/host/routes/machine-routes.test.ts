import { expect, it, spyOn } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SocketOwner } from "../core/connections.ts";
import { createServer } from "../index.ts";
import { handleRequest } from "./dispatch.ts";

it("cancels only the pending remote terminal when its browser disconnects", async () => {
  const stateDir = mkdtempSync(join(tmpdir(), "ovis-terminal-opening-"));
  const token = "terminal-opening-test";
  const app = createServer({ port: 0, hostname: "127.0.0.1", stateDir, token, machines: true, sidecar: false, tailscaleOwner: null, accountService: { url: "off" } });
  const machines = app.context.services.core.machines!;
  const pending = Promise.withResolvers<void>();
  const answer = Promise.withResolvers<Response>();
  const disconnected = Promise.withResolvers<void>();
  let pendingFirst = true;
  const bridge = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch(request, server) {
      if (pendingFirst) {
        pendingFirst = false;
        request.signal.addEventListener("abort", () => disconnected.resolve(), { once: true });
        pending.resolve();
        return answer.promise;
      }
      return server.upgrade(request) ? undefined : new Response(null, { status: 400 });
    },
    websocket: { message() {} },
  });
  let tracked = 0;
  const endpoint = spyOn(machines, "endpoint").mockReturnValue({ url: bridge.url.origin, token: "test" });
  const track = spyOn(machines, "trackTerminal").mockImplementation(() => { tracked++; return () => { tracked--; }; });
  const upgraded: SocketOwner[] = [];
  const origin = `http://127.0.0.1:${app.port}`;
  const open = (signal: AbortSignal) => handleRequest(new Request(`${origin}/ws?machine_id=desk`, {
    signal, headers: { origin, host: new URL(origin).host, authorization: `Bearer ${token}` },
  }), {
    ...app.context,
    requestIP: () => ({ address: "127.0.0.1" }),
    upgrade(_request, { data }) { upgraded.push(data.relay!); return true; },
  });
  try {
    const first = new AbortController();
    const opening = open(first.signal);
    await pending.promise;
    expect(tracked).toBe(1);
    const second = new AbortController();
    expect(await open(second.signal)).toBeUndefined();
    expect(tracked).toBe(2);
    first.abort();
    expect(tracked).toBe(1);
    expect((await opening)?.status).toBe(502);
    await disconnected.promise;
    expect(upgraded).toHaveLength(1);
    // Once upgraded, only the socket owner should release the relay.
    second.abort();
    expect(tracked).toBe(1);
    upgraded[0]!.close();
    expect(tracked).toBe(0);
    expect((await open(first.signal))?.status).toBe(502);
    expect(endpoint).toHaveBeenCalledTimes(2);
  } finally {
    answer.resolve(new Response(null, { status: 503 }));
    for (const relay of upgraded) relay.close();
    endpoint.mockRestore();
    track.mockRestore();
    await bridge.stop(true);
    await app.stop();
    rmSync(stateDir, { recursive: true, force: true });
  }
});
