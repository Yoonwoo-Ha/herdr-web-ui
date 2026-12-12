import { spyOn } from "bun:test";
import { type AddressInfo, Server } from "node:net";
import type { Socket } from "bun";
import { newBridgeKey, serveBridgeChannel } from "./bridge-channel.ts";
import { SshConnection } from "./ssh.ts";

type Relay = ReturnType<typeof Bun.serve>;

/** The key every stand-in bridge's protected channel answers with (bridge-channel.ts), and what a registration names of it. */
export const FIXTURE_BRIDGE = newBridgeKey();
export const fixtureChannel = (port: number): { bridge_key: string; channel_port: number } => ({ bridge_key: FIXTURE_BRIDGE.publicKey, channel_port: port });

/** A stand-in bridge's protected channel, on a port of its own, carrying each connection to its HTTP stand-in at `target`. */
export function channelInFront(target: number): { port: number; stop(): void } {
  return serveBridgeChannel(FIXTURE_BRIDGE.keyPair, target);
}

/**
 * Runs `run` each time this process lets go of a TCP port (a node:net server's close), after the port is free and before
 * whoever closed it hears so. `once`: only the next port let go. Returns its undo.
 */
export function onPortRelease(run: (address: AddressInfo) => void, once = false): () => void {
  const original = Object.getOwnPropertyDescriptor(Server.prototype, "close")!;
  const close = original.value as (this: Server, done?: (error?: Error) => void) => Server;
  const restore = () => Object.defineProperty(Server.prototype, "close", original);
  Server.prototype.close = function (this: Server, done?: (error?: Error) => void) {
    const address = this.address();
    if (once) restore();
    return close.call(this, (error?: Error) => {
      if (address && typeof address === "object") run(address);
      done?.(error);
    });
  } as typeof Server.prototype.close;
  return restore;
}

/**
 * Another program on this PC that takes a TCP port the moment this process lets go of it, and answers there with `answer`:
 * what a port found free, let go and listened on again later meets. `once`: only the next port let go. Returns its undo.
 */
export function squatReleasedPorts(answer: (socket: Socket<undefined>, data: Buffer) => void = () => {}, once = false): () => void {
  const squatters: { stop(closeActive?: boolean): void }[] = [];
  const undo = onPortRelease((address) => {
    try { squatters.push(Bun.listen({ hostname: address.address, port: address.port, socket: { data: answer } })); } catch {}
  }, once);
  return () => {
    undo();
    for (const squatter of squatters) squatter.stop(true);
  };
}

type Writable = { write(bytes: Uint8Array): number; end(): void };

/** Writes in order to a socket, keeping what it could not take until its `drain` (a full send buffer takes part of a write). */
export class Queue {
  private held: Uint8Array[] = [];
  private ending = false;
  constructor(private readonly socket: Writable) {}
  write(bytes: Uint8Array): void {
    if (this.held.length === 0) {
      const written = Math.max(this.socket.write(bytes), 0);
      if (written === bytes.byteLength) return;
      bytes = bytes.subarray(written);
    }
    this.held.push(new Uint8Array(bytes));
  }
  drain(): void {
    while (this.held.length) {
      const head = this.held[0]!;
      const written = Math.max(this.socket.write(head), 0);
      if (written < head.byteLength) { this.held[0] = head.subarray(written); return; }
      this.held.shift();
    }
    if (this.ending) this.socket.end();
  }
  end(): void {
    this.ending = true;
    if (this.held.length === 0) this.socket.end();
  }
}

/**
 * ssh's local forward as bytes: each connection to its port, one of its own, carried, as it is, to `127.0.0.1:target`.
 * `seen` takes each chunk on its way, up (to the target) and down.
 */
export function tcpForward(target: number, seen?: (direction: "up" | "down", chunk: Uint8Array) => void): { port: number; stop(): void } {
  type Side = { toRemote?: Queue; toLocal?: Queue; held: Uint8Array[]; ended: boolean };
  const listener = Bun.listen<Side>({ hostname: "127.0.0.1", port: 0, socket: {
    open(local) {
      local.data = { held: [], ended: false, toLocal: new Queue(local) };
      void Bun.connect<{ local: typeof local }>({ hostname: "127.0.0.1", port: target, data: { local }, socket: {
        open(remote) {
          const toRemote = new Queue(remote);
          local.data.toRemote = toRemote;
          for (const chunk of local.data.held) toRemote.write(chunk);
          local.data.held = [];
          if (local.data.ended) toRemote.end();
        },
        data(remote, chunk) { seen?.("down", new Uint8Array(chunk)); remote.data.local.data.toLocal!.write(chunk); },
        drain(remote) { remote.data.local.data.toRemote?.drain(); },
        close(remote) { remote.data.local.data.toLocal!.end(); },
        error(remote) { remote.data.local.data.toLocal!.end(); },
      } }).catch(() => local.end());
    },
    data(local, chunk) {
      seen?.("up", new Uint8Array(chunk));
      if (local.data.toRemote) local.data.toRemote.write(chunk);
      else local.data.held.push(new Uint8Array(chunk));
    },
    drain(local) { local.data.toLocal?.drain(); },
    close(local) { local.data.ended = true; local.data.toRemote?.end(); },
    error(local) { local.data.ended = true; local.data.toRemote?.end(); },
  } });
  return { port: listener.port, stop: () => listener.stop(true) };
}

/**
 * Each forward's stand-in serves the bridge's relay (`serve`, given the bridge's port, kept in `relays`) on a port of its
 * own, behind a stand-in protected channel on a port of its own too, which is the port the forward reports.
 */
export function tunnelRelays(relays: Relay[], serve: (remotePort: number) => Relay): { mockRestore(): void }[] {
  return [
    spyOn(SshConnection.prototype, "forward").mockImplementation(async (remotePort) => {
      const relay = serve(remotePort);
      const front = channelInFront(relay.port!);
      relays.push(relay, { stop: async () => front.stop(), port: front.port } as unknown as Relay);
      return { port: front.port, listening: () => relay.port !== undefined, close: async () => { await relay.stop(true); } };
    }),
  ];
}

/** a registration as the PC's registry read sends it (remote-host.ts parseDescriptors): BODY and its JSON in base64 */
export const registryLine = (descriptor: object, path = "/home/fixture/.ovis/bridges/a1.json"): string => `BODY ${path} ${Buffer.from(JSON.stringify(descriptor)).toString("base64")}`;
