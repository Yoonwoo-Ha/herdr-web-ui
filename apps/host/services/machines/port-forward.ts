/**
 * A browser's TCP forward to a port on a PC reached over SSH. MachineManager keeps each PC's open and pending forwards on
 * its runtime; this opens them.
 */
import { LOCAL_MACHINE, type Machine } from "../../../../packages/protocol/machines.ts";
import type { SshConnection, SshForward } from "./ssh.ts";

const WEB_FORWARDS_PER_MACHINE = 8;

export class MachineForwardError extends Error {
  constructor(readonly code: "machine_not_found" | "forward_not_ssh" | "machine_offline" | "forward_busy" | "forward_cancelled" | "forward_failed", message: string) {
    super(message);
  }
}

interface WebForward { port: number; ssh: SshForward; retiring?: true }

/** One opening shared by every request for the same bind and port: cancelled only once all of them left. */
interface PendingWebForward { opening: Promise<number>; waiters: number; abort: AbortController }

export interface WebForwards {
  open: Map<string, WebForward>;
  pending: Map<string, PendingWebForward>;
  tail: Promise<unknown>;
}

/** What a forward reads of the PC's runtime, each time: it holds the forwards and stops when the connection changes. */
interface ForwardedPc {
  readonly machine: Pick<Machine, "kind" | "state">;
  readonly ssh?: SshConnection | undefined;
  webForwards?: WebForwards | undefined;
}

/** A browser's local TCP forward is separate from the bridge and belongs to this SSH connection. */
export async function openWebForward(runtime: ForwardedPc | undefined, id: string, remotePort: number, bind: string, ovisPort: number, signal: AbortSignal): Promise<number> {
  const cancelled = () => new MachineForwardError("forward_cancelled", "Opening this SSH port forward was cancelled");
  if (signal.aborted) throw cancelled();
  if (id === LOCAL_MACHINE || (runtime && runtime.machine.kind !== "ssh")) throw new MachineForwardError("forward_not_ssh", "This PC is not connected over SSH");
  if (!runtime) throw new MachineForwardError("machine_not_found", "PC not found");
  const ssh = runtime.ssh;
  const offline = () => new MachineForwardError("machine_offline", "Connect this PC over SSH first");
  if (!ssh?.connected() || runtime.machine.state !== "connected") throw offline();
  const forwards: WebForwards = runtime.webForwards ??= { open: new Map(), pending: new Map(), tail: Promise.resolve() };
  const key = `${bind}:${remotePort}`;
  // Each request waits on its own signal; an aborted one alone is told so.
  const wait = async (entry: PendingWebForward): Promise<number> => {
    entry.waiters++;
    const left = Promise.withResolvers<never>();
    left.promise.catch(() => undefined);
    const leave = () => {
      if (--entry.waiters === 0) entry.abort.abort();
      left.reject(cancelled());
    };
    signal.addEventListener("abort", leave, { once: true });
    try { return await Promise.race([entry.opening, left.promise]); }
    finally { signal.removeEventListener("abort", leave); }
  };
  const pending = forwards.pending.get(key);
  if (pending) return wait(pending);
  const reuse = () => {
    const existing = forwards.open.get(key);
    if (!existing || existing.retiring) return undefined;
    if (existing.ssh.listening()) return existing.port;
    // one that stopped still holds the master's forward until a retirement ends it, and counts against the cap until then
    existing.retiring = true;
  };
  const existing = reuse();
  if (existing !== undefined) return existing;
  if (forwards.pending.size >= WEB_FORWARDS_PER_MACHINE) throw new MachineForwardError("forward_busy", "Too many ports are being opened for this PC");

  const current = () => runtime.ssh === ssh && runtime.webForwards === forwards && runtime.machine.state === "connected" && ssh.connected();
  const shared = new AbortController();
  const check = () => {
    if (shared.signal.aborted) throw cancelled();
    if (!current()) throw offline();
  };
  const retire = async (key: string, forward: WebForward) => {
    // A failed cancellation keeps the entry: counted against the cap, never returned as a working forward, and cancelled
    // again by the next retirement.
    forward.retiring = true;
    await forward.ssh.close();
    forwards.open.delete(key);
  };
  const opening = forwards.tail.then(async () => {
    try {
      check();
      const cached = reuse();
      if (cached !== undefined) return cached;
      check();
      const same = forwards.open.get(key);
      if (same?.retiring) await retire(key, same);
      else if (forwards.open.size >= WEB_FORWARDS_PER_MACHINE) {
        const oldest = forwards.open.entries().next().value;
        if (oldest) await retire(...oldest);
      }
      check();
      const tunnel = await ssh.forward(remotePort, true, bind);
      // If Ovis listens only on another interface, the forward may still get its port number there.
      if (!current() || !tunnel.listening() || tunnel.port === ovisPort) {
        await tunnel.close();
        throw new Error("The port forward is no longer listening, or took Ovis's port number");
      }
      const { port } = tunnel;
      const opened = { port, ssh: tunnel };
      forwards.open.set(key, opened);
      if (shared.signal.aborted) {
        await retire(key, opened);
        throw cancelled();
      }
      return port;
    } catch {
      check();
      throw new MachineForwardError("forward_failed", "Ovis could not open this SSH port forward");
    }
  }).finally(() => forwards.pending.delete(key));
  const entry: PendingWebForward = { opening, waiters: 0, abort: shared };
  forwards.pending.set(key, entry);
  forwards.tail = opening.catch(() => undefined);
  return wait(entry);
}
