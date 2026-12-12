import { afterEach, describe, expect, it } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, watch, writeFileSync } from "node:fs";
import { connect, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BridgeDescriptor } from "./bridge.ts";
import { provenTunnel } from "./bridge-proof.ts";
import { squatReleasedPorts } from "./machine-tunnel.fixture.ts";
import { openWebForward, type WebForwards } from "./port-forward.ts";
import { SshConnection } from "./ssh.ts";

// A stand-in for OpenSSH with connection sharing (Linux, macOS): a master that makes its control socket, and `-O forward` /
// `-O cancel` of a `-L` whose local end is a TCP address or a Unix socket path, relayed to the remote TCP address with each
// direction's end passed on as OpenSSH's channels do. A cancel answers as OpenSSH 9.6 and 10.3 do: nothing on success, and for
// a forward the master does not have "port not forwarded" with exit 0. Every cancel is logged. FAKE_CANCEL_FAILS makes the
// first one fail without reaching the master, FAKE_CANCEL_REFUSED has the master refuse the first ("port not found", exit 0),
// FAKE_CANCEL_LOST cancels and then dies before saying so, and FAKE_CANCEL_GATE holds a cancel at a FIFO.
// FAKE_FORWARD_INTERRUPTED kills `-O forward` by a signal once its forward is bound ("before": before it binds).
const FAKE_SSH = String.raw`#!/bin/sh
ctl=""; op=""; spec=""; master=""; prev=""
for a in "$@"; do
  [ "$prev" = "-S" ] && ctl="$a"
  [ "$prev" = "-O" ] && op="$a"
  [ "$prev" = "-L" ] && spec="$a"
  [ "$a" = "-M" ] && master=1
  prev="$a"
done
if [ -n "$master" ]; then : > "$ctl"; exec sleep 600; fi
key=$(printf '%s' "$spec" | cksum | cut -d' ' -f1)
if [ "$op" = cancel ]; then
  printf '%s\n' "$spec" >> "$FAKE_DIR/cancels"
  if [ -n "$FAKE_CANCEL_GATE" ]; then : > "$FAKE_DIR/cancel-waiting"; read -r _ < "$FAKE_CANCEL_GATE"; fi
  if [ -n "$FAKE_CANCEL_FAILS" ] && [ ! -e "$FAKE_DIR/cancel-failed" ]; then
    : > "$FAKE_DIR/cancel-failed"; echo "Control socket connect($ctl): Connection refused" >&2; exit 255
  fi
  pid=$(cat "$FAKE_DIR/fwd-$key" 2>/dev/null)
  if [ -z "$pid" ]; then
    printf 'mux_client_forward: forwarding request failed: port not forwarded\r\nmuxclient: master cancel forward request failed\r\n' >&2; exit 0
  fi
  if [ -n "$FAKE_CANCEL_REFUSED" ] && [ ! -e "$FAKE_DIR/cancel-refused" ]; then
    : > "$FAKE_DIR/cancel-refused"
    printf 'mux_client_forward: forwarding request failed: port not found\r\nmuxclient: master cancel forward request failed\r\n' >&2; exit 0
  fi
  kill "$pid" 2>/dev/null; rm -f "$FAKE_DIR/fwd-$key"
  [ -n "$FAKE_CANCEL_LOST" ] && kill -KILL $$
  exit 0
fi
if [ "$op" = forward ]; then
  [ "$FAKE_FORWARD_INTERRUPTED" = before ] && kill -KILL $$
  ready="$FAKE_DIR/ready-$key"; rm -f "$ready"; mkfifo "$ready"
  "$FAKE_BUN" "$FAKE_DIR/relay.ts" "$spec" "$ready" </dev/null >/dev/null 2>&1 &
  echo $! > "$FAKE_DIR/fwd-$key"; echo $! >> "$FAKE_DIR/pids"
  read -r said < "$ready"
  [ "$said" = ok ] || { echo "mux_client_forward: forwarding request failed: Port forwarding failed" >&2; exit 255; }
  [ -n "$FAKE_FORWARD_INTERRUPTED" ] && kill -KILL $$
  exit 0
fi
exit 0
`;

const RELAY = String.raw`
import { writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
const [spec, ready] = process.argv.slice(2);
const parts = spec.split(":");
const [rhost, rport] = parts.slice(-2);
const local = parts.slice(0, -2).join(":");
const server = createServer({ allowHalfOpen: true }, (client) => {
  const peer = connect({ host: rhost === "localhost" ? "127.0.0.1" : rhost, port: Number(rport), allowHalfOpen: true });
  const fail = () => { client.destroy(); peer.destroy(); };
  client.on("error", fail);
  peer.on("error", fail);
  client.pipe(peer);
  peer.pipe(client);
});
server.once("error", () => { writeFileSync(ready, "fail\n"); process.exit(1); });
const listening = () => writeFileSync(ready, "ok\n");
if (local.startsWith("/")) server.listen(local, listening);
else { const at = local.lastIndexOf(":"); server.listen(Number(local.slice(at + 1)), local.slice(0, at), listening); }
`;

describe.skipIf(process.platform === "win32")("an SSH forward over a shared connection", () => {
  const cleanups: (() => void | Promise<void>)[] = [];
  afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });

  async function connected(env: Record<string, string> = {}) {
    const root = mkdtempSync(join(tmpdir(), "herdr-ssh-forward-"));
    writeFileSync(join(root, "ssh"), FAKE_SSH);
    chmodSync(join(root, "ssh"), 0o755);
    writeFileSync(join(root, "relay.ts"), RELAY);
    const keys = ["OVIS_SSH", "FAKE_DIR", "FAKE_BUN", "FAKE_CANCEL_FAILS", "FAKE_CANCEL_REFUSED", "FAKE_CANCEL_LOST", "FAKE_CANCEL_GATE", "FAKE_FORWARD_INTERRUPTED"];
    const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
    Object.assign(process.env, { OVIS_SSH: join(root, "ssh"), FAKE_DIR: root, FAKE_BUN: process.execPath }, env);
    const ssh = new SshConnection({ destination: "pc" }, join(root, "state"), undefined, false, true);
    cleanups.push(() => {
      ssh.close();
      let pids = "";
      try { pids = readFileSync(join(root, "pids"), "utf8"); } catch {}
      for (const pid of pids.split("\n").filter(Boolean)) try { process.kill(Number(pid)); } catch {}
      for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
      rmSync(root, { recursive: true, force: true });
    });
    await ssh.start();
    const cancels = () => existsSync(join(root, "cancels")) ? readFileSync(join(root, "cancels"), "utf8").trim().split("\n") : [];
    const socketsInFolder = () => readdirSync((ssh as unknown as { dir: string }).dir).filter((name) => /^fwd-.*\.sock$/.test(name)).map((name) => join((ssh as unknown as { dir: string }).dir, name));
    const runtime: { machine: { kind: "ssh"; state: "connected" }; ssh: SshConnection; webForwards?: WebForwards } = { machine: { kind: "ssh", state: "connected" }, ssh };
    const browse = (remotePort: number) => openWebForward(runtime, "pc", remotePort, "127.0.0.1", 1, new AbortController().signal);
    return { ssh, root, cancels, socketsInFolder, runtime, browse };
  }

  function service(answer: string) {
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(answer) });
    cleanups.push(() => server.stop(true));
    return server;
  }

  /** a TCP server on loopback whose connections `serve` handles, each one's ends passed on separately */
  async function upstream(serve: (socket: Socket) => void) {
    const server = createServer({ allowHalfOpen: true }, serve);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    return (server.address() as { port: number }).port;
  }

  function received(socket: Socket): Promise<Buffer> {
    const chunks: Buffer[] = [];
    socket.on("data", (chunk: Buffer) => chunks.push(chunk));
    return new Promise((resolve, reject) => { socket.once("end", () => resolve(Buffer.concat(chunks))); socket.once("error", reject); });
  }

  // a forward whose port is found free, let go, and listened on again later loses it in between to another program; one
  // that holds the port it listens on from the start does not
  const squatOnReleasedPorts = () => cleanups.push(squatReleasedPorts());

  it("opens a browser's forward on a port nothing else can take before it listens", async () => {
    const { browse } = await connected();
    const devServer = service("dev server");
    squatOnReleasedPorts();
    const port = await browse(devServer.port!);
    expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe("dev server");
  });

  it("reaches a bridge without the channel on a port nothing else can take before it listens", async () => {
    const { ssh } = await connected();
    const bridge = service("bridge");
    squatOnReleasedPorts();
    const descriptor = { port: bridge.port, token: "a".repeat(64), pid: process.pid, socket_path: "/s", bridge_protocol: 0, bundle_version: "" } as BridgeDescriptor;
    const endpoint = await provenTunnel(ssh, descriptor, { channelPinned: false, channelBundle: false });
    expect(endpoint.transport).toBe("plain");
    expect(await (await fetch(`${endpoint.url}/`)).text()).toBe("bridge");
  });

  it("carries a reply the PC sends only after the request's sender has ended its side", async () => {
    const { ssh } = await connected();
    const port = await upstream((socket) => {
      void received(socket).then((request) => socket.end(`reply to ${request.toString()}`));
    });
    const forward = await ssh.forward(port);
    cleanups.push(() => forward.close());
    const client = connect({ host: "127.0.0.1", port: forward.port, allowHalfOpen: true });
    const reply = received(client);
    client.end("ping");
    expect((await reply).toString()).toBe("reply to ping");
  });

  it("hands a reader that paused the whole of a large reply the PC already sent and ended", async () => {
    const { ssh } = await connected();
    const body = Buffer.alloc(256 * 1024, 7);
    const sent = Promise.withResolvers<void>();
    const port = await upstream((socket) => {
      socket.once("data", () => { socket.end(body); socket.once("finish", () => sent.resolve()); });
    });
    const forward = await ssh.forward(port);
    cleanups.push(() => forward.close());
    const client = connect({ host: "127.0.0.1", port: forward.port, allowHalfOpen: true });
    client.pause();
    client.write("send");
    await sent.promise;
    const reply = received(client);
    client.resume();
    expect((await reply).equals(body)).toBe(true);
  });

  // a cancel that never reached the master, and one the master refused with exit 0 while its forward still stood
  for (const [how, env] of [["a cancel failed", { FAKE_CANCEL_FAILS: "1" }], ["the master refused a cancel", { FAKE_CANCEL_REFUSED: "1" }]] as const) it(`cancels again at the next retirement after ${how}, and counts the forward against the cap until then`, async () => {
    const { runtime, browse, cancels } = await connected(env);
    for (let port = 20_001; port <= 20_008; port++) await browse(port);
    await expect(browse(20_009)).rejects.toMatchObject({ code: "forward_failed" });
    expect(cancels()).toHaveLength(1);
    expect(runtime.webForwards!.open.size).toBe(8);
    expect(runtime.webForwards!.open.has("127.0.0.1:20001")).toBe(true);
    await browse(20_009);
    expect(cancels()).toHaveLength(2);
    expect(cancels().every((spec) => spec.endsWith(":localhost:20001"))).toBe(true);
    expect(runtime.webForwards!.open.size).toBe(8);
    expect(runtime.webForwards!.open.has("127.0.0.1:20001")).toBe(false);
  });

  it("cancels a bridge forward whose opening was cut off after the master may have bound it", async () => {
    const { ssh, cancels } = await connected({ FAKE_FORWARD_INTERRUPTED: "1" });
    await expect(ssh.forward(7317)).rejects.toThrow();
    expect(cancels()).toHaveLength(1);
    expect(cancels()[0]).toEndWith(":127.0.0.1:7317");
  });

  it("keeps a cancel that failed after an opening was cut off, and sends it again before admitting the next forward", async () => {
    const { browse, cancels } = await connected({ FAKE_FORWARD_INTERRUPTED: "1", FAKE_CANCEL_FAILS: "1" });
    await expect(browse(20_101)).rejects.toMatchObject({ code: "forward_failed" });
    expect(cancels()).toHaveLength(1);
    delete process.env["FAKE_FORWARD_INTERRUPTED"];
    const devServer = service("dev server");
    const port = await browse(devServer.port!);
    expect(cancels()).toHaveLength(2);
    expect(cancels().every((spec) => spec.endsWith(":localhost:20101"))).toBe(true);
    expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe("dev server");
  });

  // the master answers a cancel of a forward it does not have with "port not forwarded": that forward is settled
  for (const [how, env, cancelled] of [
    ["cut off before the master bound it", { FAKE_FORWARD_INTERRUPTED: "before" }, 1],
    ["whose cancel took effect but whose reply was lost", { FAKE_FORWARD_INTERRUPTED: "1", FAKE_CANCEL_LOST: "1" }, 2],
  ] as const) it(`settles an opening ${how}, and opens another port on the same connection`, async () => {
    const { browse, cancels } = await connected(env);
    await expect(browse(20_201)).rejects.toMatchObject({ code: "forward_failed" });
    delete process.env["FAKE_FORWARD_INTERRUPTED"];
    delete process.env["FAKE_CANCEL_LOST"];
    const devServer = service("dev server");
    const port = await browse(devServer.port!);
    expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe("dev server");
    expect(cancels()).toHaveLength(cancelled);
    expect(cancels().every((spec) => spec.endsWith(":localhost:20201"))).toBe(true);
  });

  it("keeps no cancel for later once the connection closed while it was on its way", async () => {
    const gates = mkdtempSync(join(tmpdir(), "herdr-cancel-gate-"));
    cleanups.push(() => rmSync(gates, { recursive: true, force: true }));
    const gate = join(gates, "gate");
    await Bun.$`mkfifo ${gate}`;
    const { ssh, root } = await connected({ FAKE_FORWARD_INTERRUPTED: "1", FAKE_CANCEL_GATE: gate });
    const waiting = Promise.withResolvers<void>();
    const watcher = watch(root, (_event, name) => { if (name === "cancel-waiting") waiting.resolve(); });
    cleanups.push(() => watcher.close());
    const forwarding = ssh.forward(7317);
    forwarding.catch(() => {});
    await waiting.promise;
    ssh.close();
    await expect(forwarding).rejects.toThrow();
    expect((ssh as unknown as { unsettled: Map<string, unknown> }).unsettled.size).toBe(0);
  });

  it("retires a forward whose socket to the master is gone, and opens a working one for the next request", async () => {
    const { browse, cancels, socketsInFolder } = await connected();
    const devServer = service("dev server");
    const first = await browse(devServer.port!);
    const [socket] = socketsInFolder();
    rmSync(socket!);
    await expect(fetch(`http://127.0.0.1:${first}/`)).rejects.toThrow();
    const second = await browse(devServer.port!);
    // the system may hand the closed relay's port number out again: the master's socket tells the two forwards apart
    expect(socketsInFolder()).toHaveLength(1);
    expect(socketsInFolder()).not.toContain(socket);
    expect(await (await fetch(`http://127.0.0.1:${second}/`)).text()).toBe("dev server");
    expect(cancels()).toHaveLength(1);
  });

  it("keeps a forward for everyone else when one browser connection drops", async () => {
    const { browse } = await connected();
    const devServer = service("dev server");
    const port = await browse(devServer.port!);
    const dropped = connect({ host: "127.0.0.1", port });
    await new Promise<void>((resolve) => dropped.once("connect", () => resolve()));
    const gone = new Promise<void>((resolve) => dropped.once("close", () => resolve()));
    dropped.destroy();
    await gone;
    expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe("dev server");
    expect(await browse(devServer.port!)).toBe(port);
  });
});
