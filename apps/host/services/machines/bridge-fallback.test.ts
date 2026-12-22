import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BRIDGE_PROTOCOL, type Machine, type MachineRoster, REMOTE_BUNDLE_VERSION } from "../../../../packages/protocol/machines.ts";
import { CompletionTracker } from "../../panes/completion.ts";
import { MIN_HC_VERSION } from "../../../../packages/protocol/hc-version.ts";
import type { PushService } from "../notify/push-payload.ts";
import type { BridgeDescriptor } from "./bridge.ts";
import { bridgeTransport, channelReady, leftoverStopCommand } from "./bridge-proof.ts";
import { BRIDGE_CHANNEL_GONE, BRIDGE_LEGACY_CHANNEL, registryUnsafe } from "./machine-setup.ts";
import { registryLine, channelInFront, fixtureChannel, tcpForward } from "./machine-tunnel.fixture.ts";
import { MachineManager } from "./machines.ts";
import { LEFTOVER_ASK_MS } from "./machines-parts.ts";
import { handleMachineRequest } from "../../routes/machine-api.ts";
import { legacyRegistrations, posixHost, type RemoteHost } from "./remote-host.ts";
import { SshConnection } from "./ssh.ts";

const SOCKET = "/home/fixture/.config/herdr/herdr.sock";
const cleanups: (() => unknown)[] = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });

/**
 * PCs over SSH as this app reaches them, each by its destination: the bridge it registers, and its HTTP side, which says
 * what was sent to it and lets in that bridge's token alone. A forward to a bridge whose registration names a channel gets
 * the channel in front of that side; one to a bridge without, that side itself, as before the channel.
 */
function pcs() {
  const bridges = new Map<string, BridgeDescriptor>();
  const heard = new Map<string, string[]>();
  const forwards: string[] = [];
  /** what each forward ever opened carried, in the order they were opened (never cleared): whose request is whose */
  const carried: string[][] = [];
  /** each PC's sshd host key, by destination: a PC reached at another address answers with the same one */
  const hostKeys = new Map<string, string>();
  /** destinations whose forward something else answers with bytes no channel speaks */
  const junk = new Set<string>();
  /** destinations whose registry path the PC says is not safe to read (remote-host.ts POSIX_REGISTRATIONS) */
  const unsafe = new Map<string, string>();
  /** what each PC's folder older releases used holds (remote-host.ts legacyDescriptors), and which PCs were asked for it */
  const legacy = new Map<string, BridgeDescriptor>();
  const legacyAsked: string[] = [];
  /** every command the PCs were asked */
  const asked: string[] = [];
  /** what each PC says runs at an older bridge's pid (bridge-proof.ts leftoverNow), and how often it was asked */
  const leftovers = new Map<string, (pid: number) => string | Promise<string>>();
  const leftoverAsked: number[] = [];
  /** the older bridge each PC's old folder names once the first is gone */
  const cameBack = new Map<string, BridgeDescriptor>();
  /** the runtime each PC's bridge serves; herdr where none is named */
  const runtimes = new Map<string, "herdr-core">();
  /** how many pins the store held when each PC's bridge was first asked something */
  const pinsAtFirstAsk = new Map<string, number>();
  let pinsFile = "";
  const mocks: { mockRestore(): void }[] = [
    spyOn(posixHost, "installBundle").mockImplementation(async () => { throw new Error("nothing is installed here"); }),
    spyOn(SshConnection.prototype, "start").mockResolvedValue(undefined),
    spyOn(SshConnection.prototype, "close").mockImplementation(() => {}),
    spyOn(SshConnection.prototype, "connected").mockReturnValue(true),
  ];
  cleanups.push(() => { for (const mock of mocks) mock.mockRestore(); });
  mocks.push(spyOn(SshConnection.prototype, "run").mockImplementation(async function (this: SshConnection, script: string) {
    asked.push(script);
    const at = /^at (\d+) was$/m.exec(script);
    if (at) {
      leftoverAsked.push(Number(at[1]));
      const said = await (leftovers.get(this.target.destination) ?? (() => ""))(Number(at[1]));
      const old = said === "none" ? cameBack.get(this.target.destination) : undefined;
      return [`was ${said}`, ...(old ? [registryLine(old), `is ${old.pid} linux S ${old.birth!.value}`] : ["absent"]), "new 31025"].join("\n");
    }
    const descriptor = bridges.get(this.target.destination)!;
    const key = hostKeys.get(this.target.destination) ?? `ssh-ed25519 AAAA${this.target.destination}`;
    const registrations = unsafe.has(this.target.destination) ? `UNSAFE ${unsafe.get(this.target.destination)}` : descriptor ? registryLine(descriptor) : "";
    if (script.includes(".config/herdr-web-ui/bridges/")) {
      legacyAsked.push(this.target.destination);
      const old = legacy.get(this.target.destination);
      return old ? registryLine(old) : "";
    }
    if (script.startsWith("ovis_uid=")) return descriptor ? registryLine(descriptor) : "";
    if (script.includes("uname")) return `Linux\nx86_64\n/home/fixture\n/home/fixture/.config\n/usr/bin/herdr\nbundle-ready\nhostkey ${key}\nlogin fixture\n${registrations}\n`;
    if (script.includes("socket=")) return SOCKET;
    if (script.includes("--version")) return "herdr 0.9.3";
    if (script.includes("kill -0")) return "live";
    throw new Error(`Unexpected remote command: ${script}`);
  }));
  mocks.push(spyOn(SshConnection.prototype, "forward").mockImplementation(async function (this: SshConnection) {
    const at = this.target.destination;
    // a registration only the old folder has is reached the plain way, whatever channel it names
    const descriptor = bridges.get(at) ?? legacy.get(at)!;
    const channel = channelReady(descriptor) && bridges.has(at);
    forwards.push(`${at} ${channel ? "channel" : "plain"}`);
    const thisForward: string[] = [];
    carried.push(thisForward);
    if (junk.has(at)) {
      const squatter = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data(socket) { socket.write("\x00\x00\x00\x05\x09junk"); } } });
      cleanups.push(() => squatter.stop(true));
      return { port: squatter.port, listening: () => true, close: async () => { squatter.stop(true); } };
    }
    const http = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request, server) {
      if (pinsFile && !pinsAtFirstAsk.has(at)) pinsAtFirstAsk.set(at, existsSync(pinsFile) ? readdirSync(pinsFile).length : 0);
      const authorization = request.headers.get("authorization") ?? "";
      (heard.get(at) ?? heard.set(at, []).get(at)!).push(authorization);
      thisForward.push(authorization);
      if (authorization !== `Bearer ${descriptor.token}`) return new Response("unauthorized", { status: 401 });
      const path = new URL(request.url).pathname;
      if (path === "/api/bridge") return Response.json({ ...descriptor, socket_id: "fixture:1", herdr: runtimes.has(at) ? { version: MIN_HC_VERSION, protocol: 22, runtime: runtimes.get(at) } : { version: "0.9.3", protocol: 22 } });
      // a bridge's session as it sends one: panes and agents, both lists (remote-frames.ts remoteSnapshot)
      if (path === "/api/session") return Response.json({ snapshot: { panes: [], agents: [], workspaces: [] } });
      if (path === "/ws" && server.upgrade(request)) return;
      return new Response("not found", { status: 404 });
    }, websocket: { message() {} } });
    const front = channel ? channelInFront(http.port!) : tcpForward(http.port!);
    cleanups.push(() => http.stop(true), () => front.stop());
    return { port: front.port, listening: () => true, close: async () => { front.stop(); } };
  }));
  return { bridges, heard, forwards, carried, hostKeys, junk, unsafe, legacy, legacyAsked, asked, leftovers, leftoverAsked, cameBack, runtimes, pinsAtFirstAsk, watchPins: (dir: string) => { pinsFile = join(dir, "bridge-pins"); } };
}

/** a bridge this app started, of this app's version, with or without a protected channel */
const bridge = (port: number, token: string, channel: boolean): BridgeDescriptor => ({
  pid: port, port, token, socket_path: SOCKET, managed_remote: true, bridge_protocol: BRIDGE_PROTOCOL, bundle_version: REMOTE_BUNDLE_VERSION,
  birth: { platform: "linux", value: `00000000-0000-4000-8000-000000000000:${port}` }, ...(channel ? fixtureChannel(port) : {}),
});

function manager(dir: string): MachineManager {
  const made = new MachineManager(dir, { seed() {} } as unknown as PushService, new CompletionTracker(null));
  cleanups.push(() => made.stop());
  return made;
}

/** waits, by the manager's own events, until its PCs show what `test` asks; five seconds at most */
function until(made: MachineManager, test: (list: Machine[]) => boolean): Promise<Machine[]> {
  const { promise, resolve, reject } = Promise.withResolvers<Machine[]>();
  const deadline = AbortSignal.timeout(5_000);
  const check = () => { const list = made.list(); if (test(list)) { stop(); resolve(list); } };
  const stop = made.subscribe(check, { internal: true });
  deadline.addEventListener("abort", () => { stop(); reject(new Error(`waited in vain; PCs: ${JSON.stringify(made.list().map(({ id, state, error }) => ({ id, state, error })))}`)); }, { once: true });
  check();
  return promise;
}
const pc = (list: Machine[], id: string) => list.find((machine) => machine.id === id);

describe("the protected channel's fallback for bridges too old for it", () => {
  it("reaches an older bridge this build cannot update as before, records the PC as a fallback PC and names it on its row", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ovis-bridge-fallback-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const { bridges, heard, forwards } = pcs();
    const token = "a".repeat(64);
    bridges.set("old-pc", bridge(31001, token, false));
    const made = manager(dir);
    const warned: string[] = [];
    const warn = spyOn(console, "warn").mockImplementation((...words: unknown[]) => { warned.push(words.map(String).join(" ")); });
    cleanups.push(() => warn.mockRestore());
    const { machine_id: id } = made.setup({ destination: "old-pc" });
    const list = await until(made, (all) => pc(all, id)?.state === "connected");
    // the log names a fixed reason and this app's id for the PC, nothing the PC's registration says
    expect(warned.filter((line) => line.includes("fallback"))).toEqual([`ssh_bridge_fallback reason=no_channel machine=${id}`]);
    expect(pc(list, id)).toMatchObject({ bridge_fallback: true });
    expect(made.fallbackPcs()).toEqual([id]);
    // today's path: the plain forward, with the bridge's token, as before the channel
    expect(forwards.every((forward) => forward === "old-pc plain")).toBe(true);
    expect(heard.get("old-pc")).toContain(`Bearer ${token}`);
  });

  it("refuses a registration without the channel once the PC's bridge has opened it, after a restart too, and sends it nothing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ovis-bridge-pinned-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const { bridges, forwards, carried } = pcs();
    const token = "b".repeat(64);
    bridges.set("pinned-pc", bridge(31002, token, true));
    const first = manager(dir);
    const { machine_id: id } = first.setup({ destination: "pinned-pc" });
    await until(first, (all) => pc(all, id)?.state === "connected");
    expect(first.fallbackPcs()).toEqual([]);
    await first.stop();
    // saved apart from the PC: what a restart reads
    expect(readdirSync(join(dir, "bridge-pins"))).toHaveLength(1);
    // the PC now registers a bridge without the channel: a rolled-back bridge, or a registration someone else wrote
    bridges.set("pinned-pc", bridge(31002, token, false));
    // the first manager's own channel may still deliver a request it sent before it stopped: only what the restarted one
    // opens counts here
    const openedBefore = carried.length;
    forwards.length = 0;
    const again = manager(dir);
    const refused = await until(again, (all) => pc(all, id)?.error === BRIDGE_CHANNEL_GONE);
    expect(pc(refused, id)?.state).not.toBe("connected");
    expect(pc(refused, id)?.bridge_fallback).toBeUndefined();
    expect(again.fallbackPcs()).toEqual([]);
    expect(forwards).toEqual([]);
    expect(carried.slice(openedBefore).flat()).toEqual([]);
  });

  it("lists exactly the PCs reached through the fallback", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ovis-bridge-fallback-list-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const { bridges } = pcs();
    bridges.set("older", bridge(31003, "c".repeat(64), false));
    bridges.set("current", bridge(31004, "d".repeat(64), true));
    const made = manager(dir);
    // one setup at a time, as the app runs them
    const older = made.setup({ destination: "older" }).machine_id;
    await until(made, (all) => pc(all, older)?.state === "connected");
    const current = made.setup({ destination: "current" }).machine_id;
    const list = await until(made, (all) => pc(all, older)?.state === "connected" && pc(all, current)?.state === "connected");
    expect(made.fallbackPcs()).toEqual([older]);
    expect([pc(list, older)?.bridge_fallback, pc(list, current)?.bridge_fallback]).toEqual([true, undefined]);
  });

  /** a manager on `dir` that connected `destination`'s bridge through its channel once, then stopped */
  async function pinnedOnce(dir: string, fixture: ReturnType<typeof pcs>, destination: string, token: string): Promise<string> {
    fixture.bridges.set(destination, bridge(31010, token, true));
    const first = manager(dir);
    const { machine_id: id } = first.setup({ destination });
    await until(first, (all) => pc(all, id)?.state === "connected");
    await first.stop();
    return id;
  }
  const temporary = (name: string) => { const dir = mkdtempSync(join(tmpdir(), `ovis-bridge-${name}-`)); cleanups.push(() => rmSync(dir, { recursive: true, force: true })); return dir; };

  it("saves the pin before the first request that carries a credential", async () => {
    const dir = temporary("pin-first");
    const fixture = pcs();
    fixture.watchPins(dir);
    await pinnedOnce(dir, fixture, "first-pc", "e".repeat(64));
    expect(fixture.pinsAtFirstAsk.get("first-pc")).toBe(1);
  });

  it("sends nothing when the pin cannot be saved", async () => {
    const dir = temporary("pin-unsaved");
    const fixture = pcs();
    // a file where the pins folder goes: nothing can be added to it
    writeFileSync(join(dir, "bridge-pins"), "");
    fixture.bridges.set("unsaved-pc", bridge(31011, "f".repeat(64), true));
    const made = manager(dir);
    const job = made.setup({ destination: "unsaved-pc" });
    await until(made, () => ["failed", "connected"].includes(made.job(job.id)?.phase ?? ""));
    expect(made.job(job.id)?.phase).toBe("failed");
    expect([...fixture.heard.values()].flat()).toEqual([]);
    expect(fixture.forwards).toEqual([]);
  });

  it("keeps the pin of a bridge that advertised the channel even when its handshake failed", async () => {
    const dir = temporary("pin-failed");
    const fixture = pcs();
    const token = "1".repeat(64);
    fixture.bridges.set("squatted-pc", bridge(31012, token, true));
    fixture.junk.add("squatted-pc");
    const first = manager(dir);
    const job = first.setup({ destination: "squatted-pc" });
    await until(first, () => ["failed", "connected"].includes(first.job(job.id)?.phase ?? ""));
    expect(first.job(job.id)?.phase).toBe("failed");
    await first.stop();
    fixture.junk.delete("squatted-pc");
    fixture.bridges.set("squatted-pc", bridge(31012, token, false));
    fixture.forwards.length = 0;
    const again = manager(dir);
    const retry = again.setup({ destination: "squatted-pc" });
    await until(again, () => ["failed", "connected"].includes(again.job(retry.id)?.phase ?? ""));
    expect(again.job(retry.id)).toMatchObject({ phase: "failed", error: BRIDGE_CHANNEL_GONE });
    expect([fixture.forwards, [...fixture.heard.values()].flat()]).toEqual([[], []]);
  });

  it("refuses a PC removed and added again under a new id, or reached at another address, once its bridge advertised the channel", async () => {
    const dir = temporary("pin-readded");
    const fixture = pcs();
    const token = "2".repeat(64);
    const firstId = await pinnedOnce(dir, fixture, "readded-pc", token);
    const made = manager(dir);
    made.remove(firstId);
    fixture.bridges.set("readded-pc", bridge(31010, token, false));
    const readded = made.setup({ destination: "readded-pc" });
    await until(made, () => ["failed", "connected"].includes(made.job(readded.id)?.phase ?? ""));
    expect(made.job(readded.id)).toMatchObject({ phase: "failed", error: BRIDGE_CHANNEL_GONE });
    expect(readded.machine_id).not.toBe(firstId);
    // the same PC at another address: its sshd answers with the same host key
    fixture.hostKeys.set("readded-pc.lan", "ssh-ed25519 AAAAreadded-pc");
    fixture.bridges.set("readded-pc.lan", bridge(31010, token, false));
    const elsewhere = made.setup({ destination: "readded-pc.lan" });
    await until(made, () => ["failed", "connected"].includes(made.job(elsewhere.id)?.phase ?? ""));
    expect(made.job(elsewhere.id)).toMatchObject({ phase: "failed", error: BRIDGE_CHANNEL_GONE });
    expect([...fixture.heard.values()].flat().filter((sent) => sent !== `Bearer ${token}`)).toEqual([]);
  });

  it("refuses the same PC listed by herdr once its bridge advertised the channel", async () => {
    const dir = temporary("pin-profile");
    const fixture = pcs();
    const token = "3".repeat(64);
    const savedId = await pinnedOnce(dir, fixture, "profile-pc", token);
    fixture.bridges.set("profile-pc", bridge(31010, token, false));
    const made = manager(dir);
    // the PC as herdr lists it, and no longer as a PC added here
    made.remove(savedId);
    // only what this manager opens counts: the first one's channel may still deliver a request it sent before it stopped
    const openedBefore = fixture.carried.length;
    made.watchHerdrProfiles(async () => [{ id: "herdr-profile-1", label: "From herdr", enabled: true, target: { destination: "profile-pc" } }], 60_000);
    // herdr's PC waits for the person's first connect, which is what connects it here
    const listed = (await until(made, (all) => all.some((machine) => machine.herdr_profile_id === "herdr-profile-1"))).find((machine) => machine.herdr_profile_id === "herdr-profile-1")!;
    const job = made.setup({ destination: "profile-pc", machine_id: listed.id });
    await until(made, () => ["failed", "connected"].includes(made.job(job.id)?.phase ?? ""));
    expect(made.job(job.id)).toMatchObject({ phase: "failed", error: BRIDGE_CHANNEL_GONE });
    expect(fixture.carried.slice(openedBefore).flat()).toEqual([]);
  });

  it("keeps the pin when an older release rewrites the list of PCs, or another manager writes a stale one", async () => {
    const dir = temporary("pin-rewritten");
    const fixture = pcs();
    const token = "4".repeat(64);
    // a second manager on the same folder, started before the pin, which writes the list as it knew it
    const stale = manager(dir);
    const id = await pinnedOnce(dir, fixture, "rewritten-pc", token);
    fixture.bridges.set("stale-pc", bridge(31013, "5".repeat(64), false));
    const staleJob = stale.setup({ destination: "stale-pc" });
    await until(stale, () => ["failed", "connected"].includes(stale.job(staleJob.id)?.phase ?? ""));
    await stale.stop();
    // an older release keeps only the fields it knows
    const saved = JSON.parse(readFileSync(join(dir, "machines.json"), "utf8")) as { id: string; name: string; enabled: boolean; target: unknown }[];
    writeFileSync(join(dir, "machines.json"), JSON.stringify(saved.map(({ id: savedId, name, enabled, target }) => ({ id: savedId, name, enabled, target }))));
    fixture.bridges.set("rewritten-pc", bridge(31010, token, false));
    // only what the restarted manager opens counts, as above
    const openedBefore = fixture.carried.length;
    const again = manager(dir);
    if (saved.some((row) => row.id === id)) {
      // still listed: it reconnects by itself when the app starts
      await until(again, (all) => pc(all, id)?.error === BRIDGE_CHANNEL_GONE);
    } else {
      const retry = again.setup({ destination: "rewritten-pc" });
      await until(again, () => ["failed", "connected"].includes(again.job(retry.id)?.phase ?? ""));
      expect(again.job(retry.id)).toMatchObject({ phase: "failed", error: BRIDGE_CHANNEL_GONE });
    }
    expect(fixture.carried.slice(openedBefore).flat()).toEqual([]);
  });

  it("refuses a PC whose registrations another account could change, with the path, taking no fallback and sending no token", async () => {
    const dir = temporary("registry-unsafe");
    const fixture = pcs();
    const path = "/home/fixture/.config/herdr-web-ui/bridges/a1.json";
    fixture.bridges.set("unsafe-pc", bridge(31014, "6".repeat(64), false));
    fixture.unsafe.set("unsafe-pc", path);
    const made = manager(dir);
    const job = made.setup({ destination: "unsafe-pc" });
    await until(made, () => ["failed", "connected"].includes(made.job(job.id)?.phase ?? ""));
    expect(made.job(job.id)).toMatchObject({ phase: "failed", error: registryUnsafe(path) });
    expect(made.fallbackPcs()).toEqual([]);
    expect([fixture.forwards, [...fixture.heard.values()].flat()]).toEqual([[], []]);
  });

  it("reaches an older bridge registered only in the old folder, on a PC that never advertised the channel, as before", async () => {
    const dir = temporary("legacy-only");
    const fixture = pcs();
    const token = "7".repeat(64);
    fixture.legacy.set("older-pc", bridge(31015, token, false));
    const made = manager(dir);
    const { machine_id: id } = made.setup({ destination: "older-pc" });
    await until(made, (all) => pc(all, id)?.state === "connected");
    expect(fixture.legacyAsked).toContain("older-pc");
    expect(made.fallbackPcs()).toEqual([id]);
    expect(fixture.heard.get("older-pc")).toContain(`Bearer ${token}`);
  });

  it("never reads the old folder on a PC whose bridge advertised the channel, and sends nothing to what is there", async () => {
    const dir = temporary("legacy-pinned");
    const fixture = pcs();
    await pinnedOnce(dir, fixture, "pinned-legacy-pc", "8".repeat(64));
    fixture.bridges.delete("pinned-legacy-pc");
    // the old folder's entry has a token of its own, so nothing the pinning connection sent can pass for it
    const oldToken = "5".repeat(64);
    fixture.legacy.set("pinned-legacy-pc", bridge(31010, oldToken, false));
    fixture.legacyAsked.length = 0;
    const made = manager(dir);
    const job = made.setup({ destination: "pinned-legacy-pc" });
    // with nothing in this app's folder it goes on to start a bridge of its own, which waits for the person's approval
    await until(made, () => ["approval", "failed", "connected"].includes(made.job(job.id)?.phase ?? ""));
    expect(made.job(job.id)?.phase).not.toBe("connected");
    expect([fixture.legacyAsked, [...fixture.heard.values()].flat().filter((sent) => sent === `Bearer ${oldToken}`)]).toEqual([[], []]);
  });

  it("takes this app's own folder over the old folder's entry for the same socket, whose token is never sent", async () => {
    const dir = temporary("legacy-shadowed");
    const fixture = pcs();
    const strictToken = "9".repeat(64), oldToken = "6".repeat(64);
    fixture.bridges.set("both-pc", bridge(31016, strictToken, true));
    fixture.legacy.set("both-pc", bridge(31017, oldToken, false));
    const made = manager(dir);
    const { machine_id: id } = made.setup({ destination: "both-pc" });
    await until(made, (all) => pc(all, id)?.state === "connected");
    expect(made.fallbackPcs()).toEqual([]);
    expect([...fixture.heard.values()].flat().filter((sent) => sent === `Bearer ${oldToken}`)).toEqual([]);
  });

  it("reads the old folder only for target sockets whose slot never advertised the channel, and keeps only their entries", async () => {
    const asked: string[] = [];
    const entry = (socket: string): BridgeDescriptor => ({ ...bridge(31020, "a".repeat(64), false), socket_path: socket, legacy: true });
    const host = { legacyDescriptors: async () => { asked.push("read"); return [entry("/a"), entry("/b"), entry("/c")]; } } as unknown as RemoteHost;
    const read = (targets: string[], pinned: string[], strict: string[] = []) => legacyRegistrations({} as SshConnection, host, strict.map(entry), targets, (socket) => pinned.includes(socket));
    expect((await read(["/a", "/b"], ["/a"])).map((d) => d.socket_path)).toEqual(["/b"]);
    expect((await read(["/a", "/b"], [], ["/b"])).map((d) => d.socket_path)).toEqual(["/a"]);
    asked.length = 0;
    expect(await read(["/a"], ["/a"])).toEqual([]);
    expect(asked).toEqual([]);
  });

  it("holds both halves of the rule: no token to an unproven peer on a pinned PC or with a channel-capable bridge", async () => {
    const old = bridge(31021, "b".repeat(64), false), capable = bridge(31022, "c".repeat(64), true);
    // a pinned PC never reaches a bridge without the channel, whatever folder its registration came from
    for (const descriptor of [old, { ...old, legacy: true as const }]) expect(() => bridgeTransport(descriptor, { channelPinned: true, channelBundle: false })).toThrow(BRIDGE_CHANNEL_GONE);
    // a channel-capable bridge is reached through its channel alone, pinned or not
    for (const channelPinned of [true, false]) expect(bridgeTransport(capable, { channelPinned, channelBundle: false })).toBe("channel");
    // an old bridge on a PC that never advertised the channel keeps today's path
    expect(bridgeTransport(old, { channelPinned: false, channelBundle: false })).toBe("plain");
    // and a registration only the old folder has that names a channel is refused, pinned or not: that folder is for bridges without one
    for (const channelPinned of [true, false]) expect(() => bridgeTransport({ ...capable, legacy: true }, { channelPinned, channelBundle: false })).toThrow(channelPinned ? BRIDGE_CHANNEL_GONE : BRIDGE_LEGACY_CHANNEL);
    const dir = temporary("capable");
    const fixture = pcs();
    fixture.bridges.set("capable-pc", capable);
    const made = manager(dir);
    const { machine_id: id } = made.setup({ destination: "capable-pc" });
    await until(made, (all) => pc(all, id)?.state === "connected");
    expect(fixture.forwards.every((forward) => forward.endsWith(" channel"))).toBe(true);
  });

  it("refuses an old-folder entry that names a channel on an unpinned PC: no forward, no token, no pin", async () => {
    const dir = temporary("legacy-key");
    const fixture = pcs();
    fixture.legacy.set("legacy-key-pc", bridge(31023, "d".repeat(64), true));
    const made = manager(dir);
    const job = made.setup({ destination: "legacy-key-pc" });
    await until(made, () => ["failed", "connected"].includes(made.job(job.id)?.phase ?? ""));
    expect(made.job(job.id)).toMatchObject({ phase: "failed", error: BRIDGE_LEGACY_CHANNEL });
    expect([fixture.forwards, [...fixture.heard.values()].flat(), made.fallbackPcs()]).toEqual([[], [], []]);
    expect(existsSync(join(dir, "bridge-pins")) ? readdirSync(join(dir, "bridge-pins")) : []).toEqual([]);
  });

  it("starts a new bridge beside an older one found only in the old folder, uses the new one, never stops the older one, and says so once", async () => {
    const dir = temporary("beside");
    const fixture = pcs();
    // a bridge of this app's from a bundle older than this build's: it needs updating
    const older = { ...bridge(31024, "e".repeat(64), false), bundle_version: String(Number(REMOTE_BUNDLE_VERSION) - 1) };
    fixture.legacy.set("beside-pc", older);
    const started: unknown[] = [];
    const mocks = [
      spyOn(posixHost, "installBundle").mockResolvedValue(undefined as never),
      spyOn(posixHost, "start").mockImplementation(async (..._args) => { started.push(1); fixture.bridges.set("beside-pc", bridge(31025, "f".repeat(64), true)); }),
    ];
    cleanups.push(() => { for (const mock of mocks) mock.mockRestore(); });
    const warned: string[] = [];
    const warn = spyOn(console, "warn").mockImplementation((...args: unknown[]) => { warned.push(String(args[0])); });
    cleanups.push(() => warn.mockRestore());
    const made = manager(dir);
    // the person approves what the setup shows (a new bridge beside the older one) the moment it asks
    const approved = spyOn(made as unknown as { wait(job: unknown): Promise<string> }, "wait").mockResolvedValue("approve");
    cleanups.push(() => approved.mockRestore());
    // the setup that updates this PC's bridge, as the update a person taps runs it
    const first = made.setup({ destination: "beside-pc", update_remote: true }, { auto: true });
    await until(made, () => ["failed", "connected"].includes(made.job(first.id)?.phase ?? ""));
    expect(made.job(first.id)?.phase).toBe("connected");
    const row = pc(made.list(), first.machine_id)!;
    expect(started).toHaveLength(1);
    expect(fixture.forwards.at(-1)).toBe("beside-pc channel");
    // the older one: still registered where it was, never asked to stop
    expect(fixture.legacy.get("beside-pc")).toEqual(older);
    expect(fixture.asked.filter((script) => /--stop-pinned|kill -TERM|kill \d|Stop-Process/.test(script))).toEqual([]);
    expect(row.leftover_bridge).toEqual({ command: leftoverStopCommand(older, "posix") });
    // a reconnect connects to the new bridge: the notice is not raised again
    const second = made.setup({ destination: "beside-pc", machine_id: first.machine_id }, { auto: true });
    await until(made, () => ["failed", "connected"].includes(made.job(second.id)?.phase ?? ""));
    expect(warned.filter((line) => line.startsWith("ssh_bridge_left_running"))).toHaveLength(1);
  });

  it("gives the one command that stops only that older bridge, by its pid, start time and command line", () => {
    const registered = { pid: 4321, socket_path: SOCKET, bundle_version: "60", managed_remote: true };
    const linux = { ...registered, birth: { platform: "linux", value: "1b4e28ba-2fa1-41d2-883f-0016d3cca427:987" } };
    const posix = leftoverStopCommand(linux, "posix")!;
    expect(posix).toContain("/proc/$born_of/stat");
    expect(posix).toContain("1b4e28ba-2fa1-41d2-883f-0016d3cca427:987");
    expect(posix).toMatch(/ \*\/remote-v60\/\*\) kill 4321;;/);
    // the one signal it sends, to that pid alone
    expect([...posix.matchAll(/\bkill\S* [^;]*/g)].map((match) => match[0])).toEqual(["kill 4321"]);
    const windows = leftoverStopCommand({ ...registered, birth: { platform: "win32", value: "1734000000000" } }, "windows")!;
    expect(windows).toContain("ProcessId=4321");
    expect(windows).toContain("ToUnixTimeMilliseconds() -eq 1734000000000");
    expect(windows).toContain("'*\\remote-v60\\*'");
    expect(windows).toContain("Stop-Process -Id 4321");
    // no start time it can check: no command, only a restart
    expect(leftoverStopCommand(registered, "posix")).toBeNull();
  });

  describe("the notice of an older bridge left running", () => {
    const OLD = 31024;
    const born = (pid: number): string => `linux S 00000000-0000-4000-8000-000000000000:${pid}`;
    /** a PC updated while its older bridge ran on beside the new one, connected, its row saying so */
    async function besideOlder(name: string, runtime?: "herdr-core") {
      const fixture = pcs();
      const said = { now: born(OLD) as string | Promise<string> };
      fixture.leftovers.set(name, () => said.now);
      if (runtime) fixture.runtimes.set(name, runtime);
      const older = { ...bridge(OLD, "e".repeat(64), false), bundle_version: String(Number(REMOTE_BUNDLE_VERSION) - 1) };
      fixture.legacy.set(name, older);
      const mocks = [
        spyOn(posixHost, "installBundle").mockResolvedValue(undefined as never),
        spyOn(posixHost, "start").mockImplementation(async () => { fixture.bridges.set(name, bridge(31025, "f".repeat(64), true)); }),
        spyOn(console, "warn").mockImplementation(() => {}),
      ];
      cleanups.push(() => { for (const mock of mocks) mock.mockRestore(); });
      const made = manager(temporary(name));
      const approved = spyOn(made as unknown as { wait(job: unknown): Promise<string> }, "wait").mockResolvedValue("approve");
      cleanups.push(() => approved.mockRestore());
      const job = made.setup({ destination: name, update_remote: true }, { auto: true });
      await until(made, () => ["failed", "connected"].includes(made.job(job.id)?.phase ?? ""));
      expect(made.job(job.id)?.error ?? null).toBeNull();
      const id = job.machine_id;
      const minutes = { count: 0 }, real = made.now, clock = spyOn(made, "now").mockImplementation(() => real() + minutes.count * LEFTOVER_ASK_MS);
      cleanups.push(() => clock.mockRestore());
      const row = () => pc(made.list(), id)!;
      const asked = async (count: number) => {
        const deadline = Date.now() + 5_000;
        while (fixture.leftoverAsked.length < count && Date.now() < deadline) await Bun.sleep(5);
        expect(fixture.leftoverAsked).toHaveLength(count);
      };
      /** the PC was asked `count` times in all, and no check is under way any more */
      const answered = async (count: number) => {
        await asked(count);
        const deadline = Date.now() + 5_000, checks = made.machines.get(id)!.leftovers as unknown as { round: object | undefined };
        while (checks.round && Date.now() < deadline) await Bun.sleep(5);
        expect(checks.round).toBeUndefined();
        expect(fixture.leftoverAsked).toHaveLength(count);
      };
      await answered(1);
      expect(row().leftover_bridge).toEqual({ command: leftoverStopCommand(older, "posix") });
      /** an owner's page opens, a minute after what came before it, and closes again */
      const page = () => { minutes.count += 1; made.subscribe(() => {}, { asks: true })(); };
      const reconnect = async () => { made.patch(id, { enabled: false }); made.patch(id, { enabled: true }); await until(made, (all) => pc(all, id)?.state === "connected"); };
      return { fixture, made, id, said, row, asked, answered, page, reconnect, older, minutes };
    }

    for (const runtime of [undefined, "herdr-core"] as const) {
      it(`goes for every page once a page asks and that process is gone, on ${runtime ?? "herdr"}`, async () => {
        const { made, id, said, row, answered, page } = await besideOlder(`gone-${runtime ?? "herdr"}`, runtime);
        page();
        await answered(2);
        expect(row().leftover_bridge).toBeDefined();
        said.now = "none";
        page();
        await until(made, (all) => pc(all, id)!.leftover_bridge === undefined);
        // nothing left to ask about
        page();
        await answered(3);
      });
    }

    it("goes for an owner's page that only polls the PCs, each PC asked at most once a minute for it, with no answer held up", async () => {
      const { fixture, made, id, said, row, asked, answered, minutes } = await besideOlder("polled");
      const poll = async (as: { owner?: boolean; readOnly?: boolean } = { owner: true }, query = "") => {
        const response = await handleMachineRequest(new Request(`http://localhost/api/machines${query}`), made, as);
        return (await response.json() as MachineRoster).machines.find((machine) => machine.id === id)!.leftover_bridge;
      };
      expect([await poll(), await poll()]).toEqual([row().leftover_bridge, row().leftover_bridge]);
      await answered(1);
      const late = Promise.withResolvers<string>();
      said.now = late.promise;
      minutes.count = 1;
      // a device that watches, the owner's too, and a guest have no PC asked, however long ago it was
      for (const as of [{ owner: true, readOnly: true }, { owner: false, readOnly: true }, { owner: false }, {}]) {
        for (const query of ["", "?compact_agents=1"]) expect(await poll(as, query)).toBeDefined();
      }
      await answered(1);
      // the answer comes while the PC has given none
      expect(await poll()).toBeDefined();
      await asked(2);
      expect(await poll()).toBeDefined();
      late.resolve("none");
      await answered(2);
      expect(await poll()).toBeUndefined();
      // nothing left to ask about
      minutes.count = 2;
      expect(await poll()).toBeUndefined();
      expect(fixture.leftoverAsked).toHaveLength(2);
    });

    it("is asked about once for an owner's ten pages, and not for a watcher or a guest that reconnects ten times", async () => {
      const { made, answered, minutes, row, reconnect } = await besideOlder("streamed");
      minutes.count = 1;
      const stream = async (as: { owner?: boolean; readOnly?: boolean }) => {
        const page = new AbortController();
        const response = await handleMachineRequest(new Request("http://localhost/api/machines/events", { signal: page.signal }), made, as);
        const read = await response.body!.getReader().read();
        expect(new TextDecoder().decode(read.value)).toContain("leftover_bridge");
        page.abort();
      };
      for (const as of [{ owner: true, readOnly: true }, { owner: false, readOnly: true }, { owner: false }, {}]) for (let i = 0; i < 10; i++) await stream(as);
      await answered(1);
      for (let i = 0; i < 10; i++) await stream({ owner: true });
      await answered(2);
      // the PC that connects again is asked at once
      await reconnect(); await answered(3);
      expect(row().leftover_bridge).toBeDefined();
    });

    it("goes when the PC connects again and the process is gone, and stays while it runs", async () => {
      const { made, id, said, row, answered, reconnect } = await besideOlder("reconnects");
      await reconnect(); await answered(2);
      expect(row().leftover_bridge).toBeDefined();
      said.now = "none";
      await reconnect();
      await until(made, (all) => pc(all, id)!.leftover_bridge === undefined);
    });

    it("stays when the PC gives no answer, and is not asked again until something asks", async () => {
      const { made, said, row, answered, page } = await besideOlder("silent");
      said.now = "";
      page(); await answered(2);
      said.now = Promise.reject(new Error("the command did not answer")); (said.now as Promise<string>).catch(() => {});
      page(); await answered(3);
      // this server's own listeners ask nothing
      made.subscribe(() => {}, { internal: true })();
      await answered(3);
      expect(row().leftover_bridge).toBeDefined();
    });

    it("stays when the PC goes away while it is asked, whatever a late answer says", async () => {
      const { made, id, said, row, asked, answered, page } = await besideOlder("leaves");
      const late = Promise.withResolvers<string>();
      said.now = late.promise;
      page(); await asked(2);
      made.patch(id, { enabled: false });
      late.resolve("none");
      await answered(2);
      expect(row().leftover_bridge).toBeDefined();
      // away, it is asked nothing
      page(); await answered(2);
    });

    it("asks once more for a page that asked during a check: the bridge may have been stopped just after it", async () => {
      const { made, id, said, asked, answered, page } = await besideOlder("stopped-since");
      const first = Promise.withResolvers<string>();
      said.now = first.promise;
      page(); await asked(2);
      said.now = "none";
      page(); page();
      first.resolve(born(OLD));
      await until(made, (all) => pc(all, id)!.leftover_bridge === undefined);
      await answered(3);
    });

    it("names a second older bridge once the first is gone", async () => {
      const { fixture, made, id, older, page } = await besideOlder("second");
      const second = { ...older, pid: 31999, birth: { platform: "linux", value: "00000000-0000-4000-8000-000000000000:31999" } };
      const first = Promise.withResolvers<string>();
      fixture.leftovers.set("second", (pid) => pid === OLD ? first.promise : born(pid));
      page();
      // found while the PC is asked about the first (pc-install.ts leftRunning)
      (made as unknown as { leftRunning(id: string, left: typeof second): void }).leftRunning(id, second);
      expect(pc(made.list(), id)!.leftover_bridge).toEqual({ command: leftoverStopCommand(older, "posix") });
      first.resolve("none");
      await until(made, (all) => pc(all, id)!.leftover_bridge?.command === leftoverStopCommand(second, "posix"));
    });

    for (const runtime of [undefined, "herdr-core"] as const) {
      it(`names the one an older Ovis elsewhere started again under a new pid, until that one is gone, on ${runtime ?? "herdr"}`, async () => {
        const name = `again-${runtime ?? "herdr"}`;
        const { fixture, made, id, older, page, row, answered } = await besideOlder(name, runtime);
        const again = { ...older, pid: 32001, birth: { platform: "linux", value: "00000000-0000-4000-8000-000000000000:32001" } };
        fixture.cameBack.set(name, again);
        fixture.leftovers.set(name, (pid) => pid === OLD ? "none" : born(pid));
        page();
        await until(made, (all) => pc(all, id)!.leftover_bridge?.command === leftoverStopCommand(again, "posix"));
        fixture.cameBack.delete(name);
        const before = fixture.leftoverAsked.length;
        page();
        await answered(before + 1);
        expect(row().leftover_bridge).toBeDefined();
        fixture.leftovers.set(name, () => "none");
        page();
        await until(made, (all) => pc(all, id)!.leftover_bridge === undefined);
      });
    }

    it("takes no answer over a connection whose ssh has ended, though nothing has told so yet", async () => {
      const { said, row, answered, page } = await besideOlder("master-gone");
      said.now = "none";
      const ended = spyOn(SshConnection.prototype, "connected").mockReturnValue(false);
      page(); await answered(2);
      expect(row().leftover_bridge).toBeDefined();
      ended.mockReturnValue(true);
    });

    it("ends a check after its second turn, however often pages ask", async () => {
      const { said, asked, answered, page } = await besideOlder("asks-on");
      const turns = [Promise.withResolvers<string>(), Promise.withResolvers<string>()];
      said.now = turns[0]!.promise;
      page(); await asked(2);
      said.now = turns[1]!.promise;
      page(); page(); turns[0]!.resolve(born(OLD)); await asked(3);
      page(); page(); turns[1]!.resolve(born(OLD));
      await answered(3);
      // the next one asks anew
      page(); await answered(4);
    });

    it("is kept through a move to another session of that PC, and asked there only once the move is saved", async () => {
      const { fixture, made, id, row, said } = await besideOlder("moves");
      const persist = spyOn(made, "persist").mockImplementation(() => { throw new Error("disk full"); });
      said.now = "none";
      const failed = made.setup({ destination: "moves", machine_id: id, session: "other" }, { auto: true });
      await until(made, () => ["failed", "connected"].includes(made.job(failed.id)?.phase ?? ""));
      persist.mockRestore();
      expect([made.job(failed.id)?.phase, row().leftover_bridge !== undefined, fixture.leftoverAsked.length]).toEqual(["failed", true, 1]);
      const moved = made.setup({ destination: "moves", machine_id: id, session: "other" }, { auto: true });
      await until(made, () => ["failed", "connected"].includes(made.job(moved.id)?.phase ?? ""));
      expect(made.job(moved.id)?.phase).toBe("connected");
      await until(made, (all) => pc(all, id)!.leftover_bridge === undefined);
    });
  });
});
