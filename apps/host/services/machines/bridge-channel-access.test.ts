import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "../../index.ts";
import type { BridgeDescriptor } from "./bridge.ts";
import { newBridgeKey, openBridgeChannel } from "./bridge-channel.ts";
import { provenTunnel } from "./bridge-proof.ts";
import { tcpForward } from "./machine-tunnel.fixture.ts";
import type { SshConnection } from "./ssh.ts";

const BRIDGE_TOKEN = "b".repeat(64);
const stops: (() => unknown)[] = [];
afterEach(async () => { while (stops.length) await stops.pop()!(); });

/**
 * A PC's own Ovis as it runs with no access token of its own, which lets in a plain local connection as its owner, with
 * its protected channel: what the app reaches over SSH with its bridge token.
 */
function standalone(hostname = "127.0.0.1", token = "") {
  const stateDir = mkdtempSync(join(tmpdir(), "ovis-channel-access-"));
  const key = newBridgeKey();
  const server = createServer({ port: 0, hostname, stateDir, token, bridgeToken: BRIDGE_TOKEN, bridgeChannel: key.keyPair, machines: false, sidecar: false, tailscaleOwner: null });
  let closing: Promise<void> | undefined;
  const close = () => closing ??= (async () => { await server.stop(); rmSync(stateDir, { recursive: true, force: true }); })();
  stops.push(close);
  const descriptor: BridgeDescriptor = { managed_remote: false, port: server.port, token: BRIDGE_TOKEN, pid: process.pid, socket_path: "/s", bridge_protocol: 1, bundle_version: "61", bridge_key: key.publicKey, channel_port: server.bridgeChannelPort! };
  return { server, descriptor, close };
}

const ssh = { whenClosed: (stop: () => void) => stops.push(stop), forward: async (remote: number) => {
  const forward = tcpForward(remote);
  stops.push(() => forward.stop());
  return { port: forward.port, listening: () => true, close: async () => { forward.stop(); } };
} } as unknown as SshConnection;

/** one HTTP/1.1 request written raw through a channel this test opens itself, and the status line that comes back */
async function throughChannel(descriptor: BridgeDescriptor, head: string): Promise<string> {
  let answer = "";
  const ended = Promise.withResolvers<void>();
  const channel = await openBridgeChannel(descriptor.channel_port!, descriptor.bridge_key!, AbortSignal.timeout(5_000), {
    onMessage: (data) => { answer += typeof data === "string" ? data : Buffer.from(data).toString("latin1"); },
    onClose: () => ended.resolve(),
  });
  await channel.send(new TextEncoder().encode(head).buffer as ArrayBuffer);
  await ended.promise;
  return answer.split("\r\n")[0] ?? "";
}

describe("who the bridge's protected channel lets in", () => {
  it("lets in no one without the bridge's token, even on a server that trusts a plain local connection", async () => {
    const { descriptor } = standalone();
    expect(await throughChannel(descriptor, "GET /api/system HTTP/1.1\r\nhost: 127.0.0.1\r\nconnection: close\r\n\r\n")).toBe("HTTP/1.1 401 Unauthorized");
    expect(await throughChannel(descriptor, `GET /api/system HTTP/1.1\r\nhost: 127.0.0.1\r\nauthorization: Bearer ${BRIDGE_TOKEN}\r\nconnection: close\r\n\r\n`)).toBe("HTTP/1.1 200 OK");
  });

  it("hands the app the adapter's own secret, never the bridge's token, and the adapter refuses anyone without that secret", async () => {
    const { descriptor } = standalone();
    const endpoint = await provenTunnel(ssh, descriptor);
    expect(endpoint.token).not.toBe(BRIDGE_TOKEN);
    expect((await fetch(`${endpoint.url}/api/system`)).status).toBe(401);
    expect((await fetch(`${endpoint.url}/api/system`, { headers: { authorization: `Bearer ${BRIDGE_TOKEN}` } })).status).toBe(401);
    expect((await fetch(`${endpoint.url}/api/system`, { headers: { authorization: `Bearer ${endpoint.token}` } })).status).toBe(200);
  });

  it("refuses a program that reaches the channel's listener directly, with the bridge's token and a channel header of its own", async () => {
    const { server } = standalone();
    const direct = (headers: Record<string, string>) => fetch(`http://127.0.0.1:${server.bridgeChannelTarget}/api/system`, { headers }).then((answer) => answer.status);
    expect(await direct({ authorization: `Bearer ${BRIDGE_TOKEN}` })).toBe(401);
    expect(await direct({ authorization: `Bearer ${BRIDGE_TOKEN}`, "x-ovis-bridge-channel": "f".repeat(64) })).toBe(401);
  });

  it("lets in the bridge's token alone through the channel, never the server's own", async () => {
    const { descriptor } = standalone("127.0.0.1", "owner-token");
    expect(await throughChannel(descriptor, "GET /api/system HTTP/1.1\r\nhost: 127.0.0.1\r\nauthorization: Bearer owner-token\r\nconnection: close\r\n\r\n")).toBe("HTTP/1.1 401 Unauthorized");
    expect(await throughChannel(descriptor, `GET /api/system HTTP/1.1\r\nhost: 127.0.0.1\r\nauthorization: Bearer ${BRIDGE_TOKEN}\r\nconnection: close\r\n\r\n`)).toBe("HTTP/1.1 200 OK");
  });

  it("puts the channel's own mark on a request that brought a forged one", async () => {
    const { descriptor } = standalone();
    expect(await throughChannel(descriptor, `GET /api/system HTTP/1.1\r\nhost: 127.0.0.1\r\nx-ovis-bridge-channel: forged\r\nauthorization: Bearer ${BRIDGE_TOKEN}\r\nconnection: close\r\n\r\n`)).toBe("HTTP/1.1 200 OK");
  });

  // a server with an access token of its own, so that its plain port lets in no local connection by itself
  it("no longer takes the bridge's token on the server's plain port once it serves a channel", async () => {
    const { server } = standalone("127.0.0.1", "owner-token");
    // refused as any wrong token is: 401, or 429 once this address has used up its guesses (auth.ts), which repeated runs do
    const answer = await fetch(`http://127.0.0.1:${server.port}/api/system`, { headers: { authorization: `Bearer ${BRIDGE_TOKEN}` } });
    expect([401, 429]).toContain(answer.status);
  });

  it("carries the channel to a listener of the server's own, never to another program on the server's port number", async () => {
    // the server on IPv6's loopback alone, and another program on IPv4's at the same port number
    // a host with no IPv6 loopback cannot hold the case; one with it must start the server there
    try { Bun.listen({ hostname: "::1", port: 0, socket: { data() {} } }).stop(true); } catch { return; }
    // the server takes a free number on ::1 and holds it, then the decoy takes that number on IPv4's loopback, so neither is
    // ever let go before its holder has it; another socket may already hold the number on IPv4 (EADDRINUSE), and then the
    // pair is closed and a fresh one started
    let pair: { server: ReturnType<typeof standalone>; decoy: ReturnType<typeof Bun.serve> } | undefined;
    for (let tries = 0; !pair && tries < 10; tries++) {
      const candidate = standalone("::1");
      try { pair = { server: candidate, decoy: Bun.serve({ hostname: "127.0.0.1", port: candidate.server.port, fetch: () => new Response("decoy") }) }; }
      catch (error) {
        if ((error as { code?: string }).code !== "EADDRINUSE") throw error;
        await candidate.close();
      }
    }
    if (!pair) throw new Error("No port number was free on both ::1 and 127.0.0.1 in 10 tries");
    const { server, decoy } = pair;
    stops.push(() => decoy.stop(true));
    const endpoint = await provenTunnel(ssh, server.descriptor);
    const answer = await fetch(`${endpoint.url}/api/system`, { headers: { authorization: `Bearer ${endpoint.token}` } });
    expect(await answer.text()).not.toBe("decoy");
    expect(answer.status).toBe(200);
  });
});
