import { randomBytes, randomUUID } from "node:crypto";
import { accountAddRelay, windowPcId, type AccountAddRelay, type AccountAddTarget, type Machine } from "../../../../packages/protocol/machines.ts";
import { decodeOffer, type RelayOffer } from "../../../../packages/mux/relay-offer.ts";
import { offerFromCode, TypedCodeError } from "../../../../packages/mux/relay-code-offer.ts";
import { TargetAccountPcError, type RelaySocket } from "../../../../packages/mux/relay-channel.ts";
import { MAX_DIRECT_CARRIERS } from "../../../../packages/mux/relay-mux.ts";
import { savedIdentityReader } from "../../relay/identity.ts";
import { AccountAddChannel } from "./account-add-channel.ts";
import { AccountPcError, accountPcOffer } from "./account-pc-offer.ts";
import { MachineActionRequired } from "./machine-setup.ts";
import { ACCOUNT_ADD_OLD_OVIS, ACCOUNT_PC_CHECK_CACHE_MAX, ACCOUNT_PC_CHECK_WINDOW_MS, ACCOUNT_PC_CHECKS_PER_WINDOW, ACCOUNT_PC_MS, ACCOUNT_PC_NEGATIVE_CACHE_MS, AccountAddError, accountAddTarget, accountPcFailure, type HeldAccountPc, type JobState, RELAY_FOUND_MS, type Runtime, WindowPcError, WindowSignatureTimeout } from "./machines-parts.ts";
import { offerChanged, openRelayPcTunnel, RelayPcKey, RelayPcRefused, relayPcLabel, removeRelayPcKey, type RouteRefusals, serverDialable, vouchedSupport, windowPcSuites, WindowRelayPcKey, type RelayPcTunnel, type VouchedSupport } from "./relay-pc.ts";
import type { SshConnection } from "./ssh.ts";

/** The MachineManager state the account PC group works on: the manager's own maps, handed over as they are. */
export interface AccountPcState {
  /** PCs typed codes found, by the ticket only the asking window got (MachineManager.foundByCode) */
  readonly foundByCode: Map<string, { offer: RelayOffer; at: number }>;
  /** keys made for other PCs of the account, by server_id, and the tickets that name them */
  readonly accountPcs: Map<string, HeldAccountPc>;
  readonly accountPcTickets: Map<string, HeldAccountPc>;
  readonly accountPcChecksInFlight: Pick<Map<string, Promise<VouchedSupport>>, "get" | "set" | "delete">;
  readonly accountPcCheckCache: Pick<Map<string, { readonly state: VouchedSupport; readonly at: number }>, "get" | "set" | "delete" | "keys" | "size">;
  readonly accountPcCheckStarts: number[];
  readonly openingWindowPcs: Pick<Map<string, { readonly abort: AbortController; readonly opened: Promise<Machine> }>, "get" | "set" | "delete">;
  readonly routeRefusals: Pick<Map<string, RouteRefusals>, "delete">;
}

/** What the account PC group asks of the MachineManager it belongs to: each read at the point the group needs it, so a spy on the manager still binds. */
export interface AccountPcPorts {
  stopped(): boolean;
  now(): number;
  /** this PC's own relay id (MachineManager's serverId option) */
  serverId(): string | undefined;
  relaySocket(): ((url: string) => RelaySocket) | undefined;
  stateDir(): string;
  /** the window's sign-in key the open window PCs were opened with */
  windowPublicKey(): string | undefined;
  setWindowPublicKey(key: string): void;
  machines(): Pick<Map<string, Runtime>, "get" | "has" | "set" | "delete" | "values">;
  jobs(): Pick<Map<string, JobState>, "get">;
  runtime(machine: Machine): Runtime;
  relayServerIds(): Set<string>;
  relayKeyPath(id: string): string;
  tunnelOptions(runtime: Runtime, generation: number): Parameters<typeof openRelayPcTunnel>[2];
  windowOpenConflict(serverId: string, refusedPairing?: string): boolean;
  dropWindowPcs(): void;
  dropWindowPc(runtime: Runtime): void;
  expireWindowPcs(): void;
  closeAccountPc(serverId: string): void;
  lost(runtime: Runtime, generation: number, error: unknown): void;
  observe(runtime: Runtime): Promise<void>;
  emit(): void;
  persist(last: "relay"): void;
  disconnect(runtime: Runtime): void;
}

/**
 * MachineManager's account PC group: the other PCs of the account it checks, keys, pairs and opens for the window
 * through the relay, the PCs typed codes and pairing links add, and an account add's take over SSH. It owns which held
 * keys are in a comparison now; every other piece of state is the manager's, and the manager's public methods delegate
 * here.
 */
export class MachineAccountPcs {
  /** the held keys (by id) whose comparison runs now (pairAccountPc): only those may be written */
  private readonly pairing = new Set<string>();

  constructor(private readonly state: AccountPcState, private readonly ports: AccountPcPorts) {}

  /**
   * Reads, over this job's connection, what the PC's own Ovis says of itself for an account add (its owner's recovery
   * socket, forwarded into this connection's private folder): its public relay fields, checked here, and its account.
   */
  async inspectForAccount(job: JobState, ssh: SshConnection, generation: number): Promise<AccountAddTarget> {
    const remote = job.accountAdd?.remoteSocket;
    if (remote === undefined) throw new MachineActionRequired(ACCOUNT_ADD_OLD_OVIS, "setup");
    const channel = job.accountAdd!.channel = await AccountAddChannel.open(ssh, remote);
    const answer = await channel.inspect() as Record<string, unknown> | null;
    if (answer !== null && typeof answer === "object" && typeof answer.error === "string") throw new MachineActionRequired(answer.error, "setup");
    const fields = accountAddTarget(answer);
    if (fields === null) throw new MachineActionRequired("That PC's Ovis answered with something this app cannot use. Update Ovis there, then try again.", "setup");
    job.accountAdd!.reached = { channel, ssh, generation, serverId: fields.server_id };
    return fields;
  }

  /**
   * The take of an account add (POST /api/account/ssh-add): tells the PC that job reached the account to join, `account`,
   * which the caller derives from this PC's own binding. Only while the job's connection stands, its PC has not
   * reconnected since, and the PC it answered for is `serverId`. The PC takes the admission on its own proof, turns its
   * relay on and answers with it (`relay`: null where its Ovis did not say).
   */
  async accountTake(jobId: string, serverId: string, account: string): Promise<{ account: string; relay: AccountAddRelay | null; unanswered?: true }> {
    const job = this.ports.jobs().get(jobId);
    const reached = job?.accountAdd?.reached;
    if (!job || !reached || job.public.phase !== "connected") throw new AccountAddError("job_not_found", "No add over SSH of that PC is waiting here. Connect to it again.");
    if (reached.serverId !== serverId) throw new AccountAddError("identity_changed", "That PC is not the one this add reached. Connect to it again.");
    const runtime = this.ports.machines().get(job.public.machine_id);
    if (!runtime || runtime.ssh !== reached.ssh || runtime.generation !== reached.generation || !reached.channel.open) {
      await reached.channel.close();
      throw new AccountAddError("disconnected", "The SSH connection to that PC ended. Connect to it again.");
    }
    // one take per inspect: the channel closes the forward once it answers, whatever it answers, but a `waiting`
    let answer: Record<string, unknown> | null;
    try { answer = await reached.channel.take(account, serverId) as Record<string, unknown> | null; }
    catch {
      // the take may have gone out and its answer been lost (the forward or the connection dropped while that PC waited
      // for its relay): it may be bound, so this PC asks it once more which account it is in, and never says "not added"
      // on a take that got no answer
      const seen = await this.inspectAgain(job, reached);
      if (seen === account) return { account, relay: null, unanswered: true };
      if (seen === undefined) throw new AccountAddError("take_unanswered", "It may have been added. Connect again to check.");
      throw new AccountAddError("refused", "That PC did not take the account");
    }
    if (answer !== null && typeof answer === "object" && typeof answer.error === "string") {
      throw new AccountAddError(typeof answer.code === "string" ? answer.code : "refused", answer.error);
    }
    if (answer === null || typeof answer !== "object" || answer.account !== account) throw new AccountAddError("account_mismatch", "That PC answered for another account");
    return { account, relay: accountAddRelay(answer.relay) };
  }

  /**
   * The account the PC a take got no answer from says it is in, asked once on a forward of its own over the same
   * connection: undefined when it cannot be asked or does not answer for the PC the add reached.
   */
  private async inspectAgain(job: JobState, reached: { ssh: SshConnection; serverId: string }): Promise<string | null | undefined> {
    const remote = job.accountAdd?.remoteSocket;
    if (remote === undefined || !reached.ssh.connected()) return undefined;
    let channel: AccountAddChannel | undefined;
    try {
      channel = await AccountAddChannel.open(reached.ssh, remote);
      const fields = accountAddTarget(await channel.inspect());
      return fields !== null && fields.server_id === reached.serverId ? fields.account : undefined;
    } catch { return undefined; }
    finally { await channel?.close(); }
  }

  /**
   * Settings → Remote PCs, with the code another PC shows (its Settings → Phone & devices → Show a code to type):
   * finds that PC as a phone does (packages/mux/relay-code-offer.ts) and holds its offer here, the one-time code in it
   * included, while the person compares the ID with the one that PC shows; addRelay with `found` then pairs with
   * it.
   */
  async relayFoundByCode(code: unknown, signal?: AbortSignal, relay?: string): Promise<{ ticket: string; server_id: string; name: string | null }> {
    if (this.ports.stopped()) throw new Error("Server stopping");
    if (typeof code !== "string" || code.length > 64) throw new TypedCodeError("not-a-code");
    const connect = this.ports.relaySocket();
    const offer = await offerFromCode(code, { ...(connect ? { connect } : {}), ...(signal ? { signal } : {}), ...(relay ? { relay } : {}) });
    if (this.ports.stopped()) throw new Error("Server stopping");
    const now = this.ports.now();
    for (const [ticket, held] of this.state.foundByCode) if (now - held.at > RELAY_FOUND_MS) this.state.foundByCode.delete(ticket);
    if (this.state.foundByCode.size >= 8) this.state.foundByCode.delete(this.state.foundByCode.keys().next().value!);
    const ticket = randomBytes(32).toString("base64url");
    this.state.foundByCode.set(ticket, { offer, at: now });
    return { ticket, server_id: offer.server_id, name: offer.name ?? null };
  }

  closeAccountPc(serverId: string): void {
    const opening = this.state.openingWindowPcs.get(serverId);
    if (opening) {
      opening.abort.abort();
      this.state.openingWindowPcs.delete(serverId);
    }
    const runtime = this.ports.machines().get(windowPcId(serverId));
    if (runtime?.windowKey) {
      this.ports.dropWindowPc(runtime);
      this.ports.emit();
    }
  }

  async openAccountPc(pc: unknown, publicKey: unknown, refusedPairing?: string, pressed = false): Promise<Machine> {
    if (this.ports.stopped()) throw new WindowPcError("machine_unavailable", "Server stopping");
    const { offer, name } = accountPcOffer(pc);
    const serverId = offer.server_id; if (pressed) this.state.routeRefusals.delete(serverId);
    if (typeof publicKey !== "string" || !/^[A-Za-z0-9_-]{122}$/.test(publicKey)) throw new WindowPcError("invalid_body", "Expected the window's public sign-in key.");
    // another sign-in in the window: what the previous one opened, and its challenges, end before anything opens for this one
    if (this.ports.windowPublicKey() !== undefined && this.ports.windowPublicKey() !== publicKey) this.ports.dropWindowPcs();
    this.ports.setWindowPublicKey(publicKey);
    const opening = this.state.openingWindowPcs.get(serverId);
    if (opening) return opening.opened;
    const existingRuntime = this.ports.machines().get(windowPcId(serverId));
    if (existingRuntime?.windowKey) return existingRuntime.machine;
    if (this.ports.windowOpenConflict(serverId, refusedPairing)) throw new WindowPcError("already_listed", "That PC is already listed.");
    const hints = pc && typeof pc === "object" && "direct" in pc && Array.isArray(pc.direct) ? pc.direct : [];
    const direct = hints.slice(0, MAX_DIRECT_CARRIERS).filter((route): route is string => typeof route === "string" && serverDialable(route));
    const abort = new AbortController();
    const opened = (async () => {
      let key: WindowRelayPcKey;
      try { key = await WindowRelayPcKey.open(offer, publicKey, direct); key.suites = windowPcSuites(this.ports.stateDir()); }
      catch { throw new WindowPcError("invalid_body", "Expected the window's public sign-in key."); }
      if (abort.signal.aborted) throw new WindowPcError("machine_unavailable", "The desktop window disconnected.");
      // by that PC's verified id: a reopen after the window was away keeps its fold state and links
      const runtime = this.ports.runtime({
        id: windowPcId(serverId), name, kind: "relay", relay: { server_id: serverId, relay: offer.relay },
        enabled: true, state: "connecting", error: null, snapshot: null, view_only: true, own_window_drives: true,
      });
      runtime.windowKey = key;
      runtime.abort = abort;
      let tunnel: RelayPcTunnel;
      try { tunnel = await openRelayPcTunnel(offer, key, this.ports.tunnelOptions(runtime, runtime.generation)); }
      catch (error) {
        if (refusedPairing === undefined && error instanceof WindowSignatureTimeout && !abort.signal.aborted) {
          const machine = await this.adoptRelayPc(runtime, undefined);
          this.ports.lost(runtime, runtime.generation, error);
          return machine;
        }
        throw offerChanged(error) ? new WindowPcError("offer_changed", error.message) : new WindowPcError("machine_unavailable", error instanceof Error ? error.message : "That PC could not be reached.");
      }
      if (abort.signal.aborted) {
        tunnel.close();
        throw new WindowPcError("machine_unavailable", "The desktop window disconnected.");
      }
      const machine = await this.adoptRelayPc(runtime, tunnel, undefined, refusedPairing);
      if (refusedPairing !== undefined && machine.state !== "connected" && this.ports.machines().get(machine.id) === runtime) this.ports.closeAccountPc(serverId);
      if (this.ports.machines().get(machine.id) !== runtime) throw new WindowPcError("machine_unavailable", "The desktop window disconnected.");
      return machine;
    })().finally(() => {
      if (this.state.openingWindowPcs.get(serverId)?.abort === abort) this.state.openingWindowPcs.delete(serverId);
    });
    this.state.openingWindowPcs.set(serverId, { abort, opened });
    this.ports.expireWindowPcs();
    return opened;
  }

  private rememberAccountPcCheck(key: string, state: VouchedSupport): void {
    if (this.ports.stopped()) return;
    this.state.accountPcCheckCache.delete(key);
    this.state.accountPcCheckCache.set(key, { state, at: this.ports.now() });
    while (this.state.accountPcCheckCache.size > ACCOUNT_PC_CHECK_CACHE_MAX) {
      const oldest = this.state.accountPcCheckCache.keys().next().value;
      if (oldest === undefined) break;
      this.state.accountPcCheckCache.delete(oldest);
    }
  }

  private checkAccountPc(offer: RelayOffer, mode: "status" | "add" = "status"): Promise<{ readonly state: VouchedSupport; readonly retry_after_ms?: number }> {
    const key = `${offer.server_id}\n${offer.server_public_key}\n${offer.relay}`;
    const running = this.state.accountPcChecksInFlight.get(key);
    if (running !== undefined) return running.then((state) => ({ state }));
    const now = this.ports.now();
    const cached = this.state.accountPcCheckCache.get(key);
    if (cached !== undefined) {
      const negative = cached.state === "offline" || cached.state === "unreachable";
      const maxAge = negative ? ACCOUNT_PC_NEGATIVE_CACHE_MS : ACCOUNT_PC_CHECK_WINDOW_MS;
      if (now - cached.at >= maxAge) this.state.accountPcCheckCache.delete(key);
      // An explicit Add checks again after a failed probe, but still shares the in-flight check and rate limit.
      else if (!negative || mode === "status") return Promise.resolve({ state: cached.state });
    }
    while (this.state.accountPcCheckStarts.length > 0 && now - this.state.accountPcCheckStarts[0]! >= ACCOUNT_PC_CHECK_WINDOW_MS) {
      this.state.accountPcCheckStarts.shift();
    }
    if (this.state.accountPcCheckStarts.length >= ACCOUNT_PC_CHECKS_PER_WINDOW) {
      const oldest = this.state.accountPcCheckStarts[0]!;
      const retry_after_ms = Math.max(1, ACCOUNT_PC_CHECK_WINDOW_MS - (now - oldest));
      return Promise.resolve({ state: "unreachable", retry_after_ms });
    }
    this.state.accountPcCheckStarts.push(now);
    const socket = this.ports.relaySocket();
    const pending = vouchedSupport(offer, socket ? { socket } : {}).then((state) => {
      this.rememberAccountPcCheck(key, state);
      return state;
    }).finally(() => {
      if (this.state.accountPcChecksInFlight.get(key) === pending) this.state.accountPcChecksInFlight.delete(key);
    });
    this.state.accountPcChecksInFlight.set(key, pending);
    return pending.then((state) => ({ state }));
  }

  async checkAccountPcs(pcs: unknown): Promise<{ server_id: string; state: VouchedSupport; retry_after_ms?: number }[]> {
    if (this.ports.stopped()) throw new Error("Server stopping");
    if (!Array.isArray(pcs) || pcs.length > 32) throw new AccountPcError("invalid", "Expected the account's PCs");
    const offers = pcs.map((pc) => accountPcOffer(pc).offer);
    // as long as a device waits for a PC (PC_ANSWER_MS): a busy PC answers late, and a PC that does not answer is not known to be off
    return Promise.all(offers.map(async (offer) => {
      const result = await this.checkAccountPc(offer);
      return { server_id: offer.server_id, state: result.state, ...(result.retry_after_ms === undefined ? {} : { retry_after_ms: result.retry_after_ms }) };
    }));
  }

  /**
   * Add a connection → Ovis relay → Add, first step: makes the key this PC would hold for that PC, in memory only, once
   * that PC said it takes such a pairing, and answers its public half for the page to name in its account admission.
   * An older PC is refused here, before anything is posted or sent to pair.
   */
  async startAccountPc(pc: unknown): Promise<{ ticket: string; key: string; label: string }> {
    if (this.ports.stopped()) throw new Error("Server stopping");
    const { offer, name } = accountPcOffer(pc);
    if (offer.server_id === this.ports.serverId()) throw new AccountPcError("self", "That is this PC.");
    if (this.ports.relayServerIds().has(offer.server_id)) throw new AccountPcError("added", "That PC is already added.");
    const { state: support, retry_after_ms: retryAfterMs } = await this.checkAccountPc(offer, "add");
    if (retryAfterMs !== undefined) throw new AccountPcError("throttled", "Too many checks right now. Try again shortly.", { retryAfterMs });
    if (support === "outdated") throw new AccountPcError("outdated", "Update Ovis on that PC first.");
    if (support === "offline") throw new AccountPcError("offline", "That PC is not on the relay now.");
    if (support === "unreachable") throw new AccountPcError("offline", "That PC could not be reached just now. Try again.");
    if (this.ports.stopped()) throw new Error("Server stopping");
    const now = this.ports.now();
    for (const [serverId, held] of this.state.accountPcs) if (now - held.at > ACCOUNT_PC_MS && !held.running) this.state.accountPcs.delete(serverId);
    for (const [ticket, held] of this.state.accountPcTickets) if (this.state.accountPcs.get(held.offer.server_id) !== held) this.state.accountPcTickets.delete(ticket);
    let held = this.state.accountPcs.get(offer.server_id);
    if (held === undefined) {
      if (this.state.accountPcs.size >= 8) this.state.accountPcs.delete(this.state.accountPcs.keys().next().value!);
      const id = randomUUID();
      // written only once that PC admits it (RelayPcKey), and only while its comparison runs or the PC it added is this
      // PC's (a later sign-in on a better route writes it again)
      const key = await RelayPcKey.create(this.ports.relayKeyPath(id), offer, () => !this.ports.stopped() && (this.pairing.has(id) || this.ports.machines().has(id)));
      if (this.ports.stopped()) throw new Error("Server stopping");
      held = this.state.accountPcs.get(offer.server_id) ?? { offer, key, id, name, at: now };
      this.state.accountPcs.set(offer.server_id, held);
    }
    const ticket = randomBytes(32).toString("base64url");
    if (this.state.accountPcTickets.size >= 32) this.state.accountPcTickets.delete(this.state.accountPcTickets.keys().next().value!);
    this.state.accountPcTickets.set(ticket, held);
    const [device] = await held.key.list();
    return { ticket, key: device!.public_spki, label: device!.label };
  }

  /**
   * After the page posts its admission, prove this server’s identity over the pinned relay channel.
   * Tell the page once that PC took the request; add the PC once it lets this one in, which it does on the account's admission
   * alone, with nothing to approve. `signal` ends the comparison,
   * and nothing is written: no key, no PC (the key stays in memory for the next Add of that PC).
   */
  async pairAccountPc(ticket: unknown, onWaiting: () => void, signal: AbortSignal): Promise<Machine> {
    if (this.ports.stopped()) throw new Error("Server stopping");
    const held = typeof ticket === "string" ? this.state.accountPcTickets.get(ticket) : undefined;
    if (held !== undefined) this.state.accountPcTickets.delete(ticket as string);
    if (held === undefined || this.state.accountPcs.get(held.offer.server_id) !== held || this.ports.now() - held.at > ACCOUNT_PC_MS) throw new AccountPcError("gone", "That request ran out. Press Add again.");
    const { offer, key, id, name } = held;
    const serverId = offer.server_id;
    if (held.running !== undefined) {
      if (!held.running.comparison.signal.aborted) throw new AccountPcError("busy", "That PC is being added in another window.");
      await held.running.done;
      if (held.running !== undefined) throw new AccountPcError("busy", "That PC is being added in another window.");
    }
    if (this.ports.stopped()) throw new Error("Server stopping");
    if (this.ports.relayServerIds().has(serverId)) throw new AccountPcError("added", "That PC is already added.");
    const keyPath = this.ports.relayKeyPath(id);
    const runtime = this.ports.runtime({
      id, name, kind: "relay", relay: { server_id: serverId, relay: offer.relay },
      enabled: true, state: "connecting", error: null, snapshot: null,
    });
    const comparison = new AbortController();
    const cancel = (): void => comparison.abort();
    signal.addEventListener("abort", cancel, { once: true });
    if (signal.aborted) cancel();
    let confirmationSent = false;
    let tunnel: RelayPcTunnel;
    let ended = (): void => {};
    held.running = { comparison, done: new Promise<void>((resolve) => { ended = resolve; }) };
    this.pairing.add(id);
    try {
      const identity = savedIdentityReader(this.ports.stateDir())();
      if (!identity) throw new RelayPcRefused("This PC has no server identity");
      tunnel = await openRelayPcTunnel(offer, key, { ...this.ports.tunnelOptions(runtime, runtime.generation), pairing: {
        identity, waiting: () => { confirmationSent = true; onWaiting(); }, signal: comparison.signal,
      } });
    } catch (error) {
      removeRelayPcKey(keyPath);
      if (key.paired && this.state.accountPcs.get(serverId) === held) this.state.accountPcs.delete(serverId);
      throw accountPcFailure(error, { confirmationSent, aborted: comparison.signal.aborted });
    } finally {
      this.pairing.delete(id);
      signal.removeEventListener("abort", cancel);
      held.running = undefined;
      ended();
    }
    if (this.state.accountPcs.get(serverId) === held) this.state.accountPcs.delete(serverId);
    return this.adoptRelayPc(runtime, tunnel, keyPath);
  }

  /**
   * Settings → Remote PCs → Add a PC through the relay: pairs with the PC whose pairing link (its Settings → Phone &
   * devices → Copy link) this is, as a phone would, and adds it once that PC admitted this one. The link's code is
   * spent here; later connections sign in with the key this pairing made.
   */
  async addRelay(link: unknown, name?: unknown, found?: unknown): Promise<Machine> {
    if (this.ports.stopped()) throw new Error("Server stopping");
    let offer: RelayOffer | null = null;
    if (found !== undefined) {
      const held = typeof found === "string" ? this.state.foundByCode.get(found) : undefined;
      if (held === undefined || this.ports.now() - held.at > RELAY_FOUND_MS) throw new Error("That PC is no longer waiting. Show a new code on it and type that.");
      this.state.foundByCode.delete(found as string);
      offer = held.offer;
    } else if (typeof link === "string" && link.length <= 4096) try { offer = decodeOffer(link.trim()); } catch { offer = null; }
    if (!offer?.code) throw new Error("That is not a pairing link. On the other PC, turn the relay on in Settings → Phone & devices and copy its link.");
    if (name !== undefined && (typeof name !== "string" || !name.trim() || name.length > 100)) throw new Error("Enter a PC name (1–100 characters)");
    const serverId = offer.server_id;
    if ([...this.ports.machines().values()].some(({ machine }) => machine.relay?.server_id === serverId)) throw new Error("That PC is already added.");
    const id = randomUUID();
    const keyPath = this.ports.relayKeyPath(id);
    const key = await RelayPcKey.create(keyPath, offer, () => !this.ports.stopped());
    const runtime = this.ports.runtime({
      id, name: (typeof name === "string" ? name.trim() : offer.name?.trim()) || "PC", kind: "relay", relay: { server_id: serverId, relay: offer.relay },
      enabled: true, state: "connecting", error: null, snapshot: null,
    });
    const generation = runtime.generation;
    let tunnel: RelayPcTunnel;
    try { tunnel = await openRelayPcTunnel(offer, key, this.ports.tunnelOptions(runtime, generation)); }
    catch (error) {
      removeRelayPcKey(keyPath);
      if (error instanceof TargetAccountPcError) throw error;
      throw new Error(error instanceof RelayPcRefused ? error.message : `That PC could not be reached through the relay: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
    return this.adoptRelayPc(runtime, tunnel, keyPath);
  }

  private async adoptRelayPc(runtime: Runtime, tunnel: RelayPcTunnel | undefined, keyPath?: string, refusedPairing?: string): Promise<Machine> {
    const { id, relay } = runtime.machine;
    const serverId = relay!.server_id;
    const generation = runtime.generation;
    const listed = keyPath === undefined ? this.ports.windowOpenConflict(serverId, refusedPairing)
      : [...this.ports.machines().values()].some(({ machine }) => machine.relay?.server_id === serverId);
    if (this.ports.stopped() || listed) {
      tunnel?.close();
      if (keyPath !== undefined) removeRelayPcKey(keyPath);
      else throw new WindowPcError(listed ? "already_listed" : "machine_unavailable", listed ? "That PC is already listed." : "Server stopping");
      throw new Error(this.ports.stopped() ? "Server stopping" : "That PC is already added.");
    }
    runtime.tunnel = tunnel; runtime.endpoint = tunnel?.endpoint;
    this.ports.machines().set(id, runtime);
    // the PC is added only once its registration is on disk: a save that fails leaves no PC, connection or key behind
    if (keyPath !== undefined) try { this.ports.persist("relay"); } catch (error) {
      this.ports.machines().delete(id);
      runtime.machine.enabled = false; this.ports.disconnect(runtime);
      removeRelayPcKey(keyPath);
      throw new Error(`This PC could not be saved (${error instanceof Error ? error.message : String(error)}). That PC already lists it under Phone & devices as ${relayPcLabel()}: revoke it there.`, { cause: error });
    }
    this.ports.emit();
    if (tunnel) try { await this.ports.observe(runtime); this.ports.emit(); } catch (e) { this.ports.lost(runtime, generation, e); }
    return runtime.machine;
  }
}
