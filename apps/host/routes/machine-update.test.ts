import { describe, expect, it, spyOn } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BRIDGE_PROTOCOL, REMOTE_BUNDLE_VERSION, type SetupJob } from "../../../packages/protocol/machines.ts";
import { MachineManager } from "../services/machines/machines.ts";
import { handleMachineRequest } from "./machine-api.ts";
import { posixHost } from "../services/machines/remote-host.ts";
import { SshConnection } from "../services/machines/ssh.ts";
import { CompletionTracker } from "../panes/completion.ts";
import type { PushService } from "../services/notify/push-payload.ts";
import { RemoteResponseTooLarge } from "../platform/remote-json.ts";
import { registryLine, channelInFront, fixtureChannel, tcpForward } from "../services/machines/machine-tunnel.fixture.ts";
import { BRIDGE_UNPINNED } from "../services/machines/machine-setup.ts";

describe("approved bridge replacement", () => {
  async function scenario(options: { identity?: Record<string, unknown>; unauthorized?: boolean; replacementProtocol?: number; initialBundle?: string; replacementBundle?: string; reconnect?: boolean; updateAgain?: boolean; repeatBundle?: string; repeatIdentity?: Record<string, unknown>; initialProtocol?: number; onlyFirst?: boolean; oversizedIdentity?: boolean; preProof?: boolean; registered?: boolean; birthless?: boolean; otherAtPid?: boolean; bundle?: string; ownBundle?: boolean | "pre-channel"; mac?: boolean } = {}) {
    const dir = mkdtempSync(join(tmpdir(), "herdr-bridge-replacement-"));
    const socket = "/home/fixture/.config/herdr/herdr.sock";
    const token = "a".repeat(64);
    let descriptor = { pid: 4242, port: 29431, token, socket_path: socket, managed_remote: true, bridge_protocol: options.initialProtocol ?? BRIDGE_PROTOCOL + 1, bundle_version: options.initialBundle ?? options.bundle ?? "older", ...(options.preProof ? {} : fixtureChannel(29431)),
      ...(options.birthless ? {} : { birth: { platform: "linux", value: "00000000-0000-4000-8000-000000000000:4242" } }) };
    let stopped = false;
    const forwarded: number[] = [];
    let replacementChecks = 0;
    const operations: string[] = [];
    const relays: { stop(force?: boolean): unknown }[] = [];
    // a build that carries a bridge bundle of its own (remote-bundle.ts carriesChannelBundle), whose manifest says its bridge
    // answers the channel, or one from before the channel that does not; installBundle is a stand-in here
    const manifest = process.env["OVIS_BUNDLE_MANIFEST"];
    if (options.ownBundle) {
      process.env["OVIS_BUNDLE_MANIFEST"] = join(dir, "manifest.json");
      writeFileSync(join(dir, "manifest.json"), JSON.stringify({ version: REMOTE_BUNDLE_VERSION, assets: { [options.mac ? "darwin-arm64" : "linux-x64"]: { url: "bundle.tgz", sha256: "0".repeat(64) } }, ...(options.ownBundle === true ? { bridge_channel: true } : {}) }));
    }
    const real = { start: SshConnection.prototype.start, run: SshConnection.prototype.run, close: SshConnection.prototype.close, forward: SshConnection.prototype.forward };
    const install = spyOn(posixHost, "installBundle").mockImplementation(async () => { operations.push("install"); });
    const manager = new MachineManager(dir, { seed() {} } as unknown as PushService, new CompletionTracker(null));
    const request = async (path: string, body?: unknown) => {
      const response = await handleMachineRequest(new Request(`http://localhost:7317/api/machines/setup${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: { origin: "http://localhost:7317", "x-herdr-machine": "1", "x-herdr-update": "1", "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }), manager, undefined, undefined, false, undefined, undefined, undefined, undefined, true);
      expect(response.ok).toBe(true);
      return response.json() as Promise<SetupJob>;
    };
    const until = async (id: string, phases: SetupJob["phase"][]) => {
      for (const deadline = Date.now() + 3000;;) {
        const job = await request(`/${id}`);
        if (phases.includes(job.phase)) return job;
        if (Date.now() >= deadline) throw new Error(`Setup stuck in ${job.phase}: ${job.error}`);
        await Bun.sleep(10);
      }
    };
    try {
      SshConnection.prototype.start = async () => {};
      SshConnection.prototype.close = () => {};
      SshConnection.prototype.run = async (script: string) => {
        // the stop that checks the process's birth and signals it in the same command (bridge-proof.ts stopRegisteredBridge)
        if (script.includes(" remote --stop-pinned 4242 ")) {
          if (options.otherAtPid) { operations.push("left running:4242"); return ""; }
          operations.push("stop:4242"); stopped = true; return "stopped";
        }
        if (script.includes("printf registered")) { operations.push(`registered:${descriptor.pid}`); return options.registered === false ? "" : "registered"; }
        if (script.startsWith("ovis_uid=")) return registryLine(descriptor);
        if (script.includes("uname")) return `${options.mac ? "Darwin\narm64" : "Linux\nx86_64"}\n/home/fixture\n/home/fixture/.config\n/usr/bin/herdr\nbundle-older\n${registryLine(descriptor)}\n`;
        if (script.includes("socket=")) return socket;
        if (script.includes("--version")) return "herdr 0.9.3";
        if (script.includes("kill -0")) return stopped && script.includes("4242") ? "" : "live";
        if (script.includes("nohup")) {
          operations.push("start");
          descriptor = { ...descriptor, pid: 4243, bridge_protocol: options.replacementProtocol ?? BRIDGE_PROTOCOL, bundle_version: options.replacementBundle ?? REMOTE_BUNDLE_VERSION, ...fixtureChannel(29431) };
          return "";
        }
        // the old folder, read only as the fallback: nothing there unless a test puts it there
        if (script.includes(".config/herdr-web-ui/bridges/")) return "";
        throw new Error(`Unexpected remote command: ${script}`);
      };
      SshConnection.prototype.forward = async (remote: number) => {
        expect(remote).toBe(descriptor.port);
        forwarded.push(descriptor.pid);
        const relay = Bun.serve({ hostname: "127.0.0.1", port: 0,
          fetch(request, server) {
            if (options.unauthorized || request.headers.get("authorization") !== `Bearer ${token}`) return new Response("unauthorized", { status: 401 });
            const path = new URL(request.url).pathname;
            if (path === "/api/bridge") {
              operations.push(`verify:${descriptor.pid}`);
              if (descriptor.pid === 4243) replacementChecks++;
              if (options.oversizedIdentity && descriptor.pid === 4242) return new Response(`{${" ".repeat(64 * 1024)}${JSON.stringify({ ...descriptor, socket_id: "fixture:1", herdr: { version: "0.9.3", protocol: 22 } }).slice(1)}`);
              return Response.json({ ...descriptor, socket_id: "fixture:1", herdr: { version: "0.9.3", protocol: 22 }, ...(descriptor.pid === 4242 ? options.identity : replacementChecks > 1 ? { ...(options.repeatBundle ? { bundle_version: options.repeatBundle } : {}), ...options.repeatIdentity } : {}) });
            }
            if (path === "/api/session") return Response.json({ snapshot: { panes: [], agents: [], workspaces: [] } });
            if (path === "/ws" && server.upgrade(request)) return;
            return new Response("not found", { status: 404 });
          }, websocket: { message() {} },
        });
        // a bridge whose registration names no channel is reached as before it (bridge-proof.ts bridgeTransport's fallback)
        const front = "bridge_key" in descriptor ? channelInFront(relay.port!) : tcpForward(relay.port!);
        relays.push(relay, front);
        return { port: front.port, listening: () => relay.port !== undefined, close: async () => { front.stop(); } };
      };
      const first = await request("", { destination: "fixture-only" });
      if (options.onlyFirst) {
        const result = await until(first.id, ["connected", "failed"]);
        return { result, operations: [...operations], registered: manager.list().filter((machine) => machine.kind === "ssh").length, forwarded, fallback: manager.fallbackPcs(), pcs: manager.list().filter((machine) => machine.kind === "ssh") };
      }
      const answered = await until(first.id, ["failed"]);
      expect(answered).toMatchObject({ action_required: options.initialBundle ? "bridge_conflict" : "update_bridge" });
      expect(manager.list().map((machine) => machine.kind)).toEqual(["local"]);
      expect(operations).toEqual([]);
      const update = await request("", { destination: "fixture-only", update_remote: true });
      const approval = await until(update.id, ["approval", "failed"]);
      if (options.initialBundle || options.birthless || options.mac) {
        expect(approval.phase).toBe("failed");
        return { result: approval, operations: [...operations], registered: 0, forwarded };
      }
      expect(approval.phase).toBe("approval");
      expect(approval.installations.join(" ")).toContain("restart this bridge");
      expect(operations).toEqual([]); // Even the explicit retry still waits for approval.
      await request(`/${update.id}`, { action: "approve" });
      let result = await until(update.id, ["connected", "failed"]);
      if ((options.reconnect || options.updateAgain) && result.phase === "connected") {
        const again = await request("", { destination: "fixture-only", machine_id: result.machine_id, ...(options.updateAgain ? { update_remote: true } : {}) });
        result = await until(again.id, ["connected", "failed"]);
      }
      return { result, operations: [...operations], registered: manager.list().filter((machine) => machine.kind === "ssh").length, forwarded, fallback: manager.fallbackPcs(), pcs: manager.list().filter((machine) => machine.kind === "ssh") };
    } finally {
      if (manifest === undefined) delete process.env["OVIS_BUNDLE_MANIFEST"]; else process.env["OVIS_BUNDLE_MANIFEST"] = manifest;
      await manager.stop();
      Object.assign(SshConnection.prototype, real);
      install.mockRestore();
      for (const relay of relays) await relay.stop(true);
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it("replaces a bridge too old to prove it holds its token without ever forwarding to it, once the PC says its pid is still that bridge", async () => {
    const { result, operations, registered, forwarded } = await scenario({ preProof: true });
    expect(result.phase).toBe("connected");
    expect(operations).toEqual(["install", "registered:4242", "stop:4242", "start", "verify:4243"]);
    expect(registered).toBe(1);
    expect(forwarded.length > 0 && forwarded.every((pid) => pid === 4243)).toBe(true);
  });
  it("never stops a bridge too old to prove itself whose pid the PC does not say is still that bridge", async () => {
    const { result, operations, registered, forwarded } = await scenario({ preProof: true, registered: false });
    expect(result.phase).toBe("failed");
    expect(result.error).toContain("no process was stopped");
    expect(operations).toEqual(["install", "registered:4242"]);
    expect([registered, forwarded]).toEqual([0, []]);
  });
  // a v60 bridge (the published bundle of this version, with no protected channel) on a build of this app before
  // remote-v61 is published: replaced by the bundle this build carries, which then answers over the channel
  it("replaces a bridge of this version with no channel by the bundle this build carries, then reaches it over the channel", async () => {
    const { result, operations, registered, forwarded, fallback, pcs } = await scenario({ preProof: true, bundle: REMOTE_BUNDLE_VERSION, initialProtocol: BRIDGE_PROTOCOL, ownBundle: true });
    expect(result.phase).toBe("connected");
    expect(operations).toEqual(["install", "registered:4242", "stop:4242", "start", "verify:4243"]);
    expect(registered).toBe(1);
    // never reached without the channel: the old bridge is never forwarded to, and the PC is no fallback PC
    expect(forwarded.length > 0 && forwarded.every((pid) => pid === 4243)).toBe(true);
    expect(fallback).toEqual([]);
    expect(pcs?.[0]?.bridge_fallback).toBeUndefined();
  });
  // a manifest from before the channel, whatever its files, is no bundle this build can update a bridge to: no regression,
  // the bridge is reached as before and the PC named as a fallback PC (bridge-proof.ts bridgeTransport)
  for (const ownBundle of [false, "pre-channel"] as const) it(`reaches a bridge of this version with no channel as before when this build carries ${ownBundle ? "only a bundle from before the channel" : "no bundle of its own"}`, async () => {
    const { result, operations, forwarded, fallback, pcs } = await scenario({ preProof: true, bundle: REMOTE_BUNDLE_VERSION, initialProtocol: BRIDGE_PROTOCOL, ownBundle, onlyFirst: true });
    expect(result.phase).toBe("connected");
    expect(operations).toEqual(["verify:4242"]);
    expect(forwarded.every((pid) => pid === 4242)).toBe(true);
    expect(fallback).toEqual([pcs![0]!.id]);
    expect(pcs?.[0]).toMatchObject({ bridge_fallback: true });
  });
  // a bridge this build has a channel bundle for, but could not stop safely to replace it: it cannot update it by itself,
  // so it is reached as before, never left stuck behind an update that would refuse (prepare-run.ts channelUpdate)
  it("reaches a Mac's bridge of this version with no channel as before, even with a channel bundle this build cannot install there safely", async () => {
    const { result, operations, fallback, pcs } = await scenario({ preProof: true, bundle: REMOTE_BUNDLE_VERSION, initialProtocol: BRIDGE_PROTOCOL, ownBundle: true, mac: true, onlyFirst: true });
    expect(result.phase).toBe("connected");
    expect(operations).toEqual(["verify:4242"]);
    expect(fallback).toEqual([pcs![0]!.id]);
  });
  it("never stops, and installs nothing for, a Mac's older bridge, which no handle bound to it could stop", async () => {
    const { result, operations, registered, forwarded } = await scenario({ preProof: true, mac: true });
    expect(result).toMatchObject({ phase: "failed", action_required: "setup", error: BRIDGE_UNPINNED });
    expect([operations, registered, forwarded]).toEqual([[], 0, []]);
  });
  it("never stops, and installs nothing for, a bridge whose registration recorded no start time", async () => {
    const { result, operations, registered, forwarded } = await scenario({ preProof: true, birthless: true });
    expect(result).toMatchObject({ phase: "failed", action_required: "setup", error: BRIDGE_UNPINNED });
    expect([operations, registered, forwarded]).toEqual([[], 0, []]);
  });
  it("leaves running another process that took the old bridge's pid, and starts nothing in its place", async () => {
    const { result, operations, registered } = await scenario({ otherAtPid: true });
    expect(result.phase).toBe("failed");
    expect(result.error).toContain("no process was stopped");
    expect(operations).toEqual(["install", "verify:4242", "left running:4242"]);
    expect(registered).toBe(0);
  });
  it("replaces a different protocol only after approval, then verifies the new bridge normally", async () => {
    const { result, operations, registered } = await scenario();
    expect(result.phase).toBe("connected");
    expect(operations).toEqual(["install", "verify:4242", "stop:4242", "start", "verify:4243"]);
    expect(registered).toBe(1);
  });
  for (const [name, options] of [
    ["unauthenticated endpoint", { unauthorized: true }],
    ["different socket", { identity: { socket_path: "/other/herdr.sock" } }],
    ["missing socket identity", { identity: { socket_id: "" } }],
    ["unknown herdr protocol", { identity: { herdr: {} } }],
    ["different process", { identity: { pid: 9999 } }],
    ["independent bridge", { identity: { managed_remote: false } }],
    ["invalid ownership flag", { identity: { managed_remote: "true" } }],
  ] as const) {
    it(`never stops the old process for an ${name}`, async () => {
      const { result, operations, registered } = await scenario(options);
      expect(result.phase).toBe("failed");
      expect(operations.some((step) => step.startsWith("stop:") || step === "start")).toBe(false);
      expect(registered).toBe(0);
    });
  }
  it("never stops the old process for an oversized identity, and names none of it", async () => {
    const { result, operations, registered } = await scenario({ oversizedIdentity: true });
    expect(result.phase).toBe("failed");
    expect(result.error).toContain(new RemoteResponseTooLarge().message);
    expect(result.error).not.toContain("a".repeat(64));
    expect(operations).toEqual(["install", "verify:4242"]);
    expect(registered).toBe(0);
  });
  it("does not connect if the replacement still speaks another protocol", async () => {
    const { result, operations, registered } = await scenario({ replacementProtocol: BRIDGE_PROTOCOL + 1 });
    expect(result).toMatchObject({ phase: "failed", action_required: "update_bridge" });
    expect(operations).toContain("verify:4243");
    expect(registered).toBe(0);
  });
  it("reconnects a connected PC using the existing bridge without installing or restarting again", async () => {
    const { result, operations, registered } = await scenario({ reconnect: true });
    expect(result.phase).toBe("connected");
    expect(registered).toBe(1);
    expect(operations.filter((step) => step === "install")).toHaveLength(1);
    expect(operations.filter((step) => step.startsWith("stop:"))).toHaveLength(1);
    expect(operations.filter((step) => step === "verify:4243")).toHaveLength(2);
  });
  it("reports an incompatible bridge started by this update as an update failure", async () => {
    const { result, registered } = await scenario({ replacementBundle: "18" });
    expect(result).toMatchObject({ phase: "failed", action_required: "update_bridge" });
    expect(result.error).not.toContain("Another app may have reconnected");
    expect(registered).toBe(0);
  });
  it("never downgrades a newer bridge even after an explicit update request", async () => {
    const { result, operations } = await scenario({ initialBundle: String(Number(REMOTE_BUNDLE_VERSION) + 1) });
    expect(result).toMatchObject({ phase: "failed", action_required: "bridge_conflict" });
    expect(result.error).toContain("Update this app");
    expect(operations).toEqual([]);
  });

  it("reuses the verified current bridge when Update is requested again", async () => {
    const { result, operations, registered } = await scenario({ updateAgain: true });
    expect(result.phase).toBe("connected");
    expect(registered).toBe(1);
    expect(operations).toEqual(["install", "verify:4242", "stop:4242", "start", "verify:4243", "verify:4243"]);
  });

  it("checks the live identity even when the descriptor claims the bridge is current", async () => {
    const { result, operations } = await scenario({ updateAgain: true, repeatBundle: "older" });
    expect(result).toMatchObject({ phase: "failed", action_required: "bridge_conflict" });
    expect(result.error).toContain("Update or disconnect the other app, then reconnect here");
    expect(operations.filter((step) => step === "install")).toHaveLength(1);
    expect(operations.filter((step) => step.startsWith("stop:"))).toHaveLength(1);
    expect(operations.filter((step) => step === "verify:4243")).toHaveLength(2);
  });

  it("preserves unrelated live identity errors during an explicit update", async () => {
    const { result, operations } = await scenario({ updateAgain: true, repeatIdentity: { socket_path: "/other/herdr.sock" } });
    expect(result.phase).toBe("failed");
    expect(result.action_required).not.toBe("bridge_conflict");
    expect(result.error).toContain("Remote bridge/socket is incompatible");
    expect(operations).toEqual(["install", "verify:4242", "stop:4242", "start", "verify:4243", "verify:4243"]);
  });


  it("never stops a bridge whose live identity is newer, even when its descriptor looks older", async () => {
    const { result, operations } = await scenario({ identity: { bridge_protocol: BRIDGE_PROTOCOL, bundle_version: String(Number(REMOTE_BUNDLE_VERSION) + 1) } });
    expect(result).toMatchObject({ phase: "failed", action_required: "bridge_conflict" });
    expect(operations).toEqual(["install", "verify:4242"]);
  });
  it("calls a newer live bridge a conflict on a plain connect, where an update cannot help", async () => {
    const { result, operations } = await scenario({ onlyFirst: true, initialProtocol: BRIDGE_PROTOCOL, initialBundle: REMOTE_BUNDLE_VERSION, identity: { bundle_version: String(Number(REMOTE_BUNDLE_VERSION) + 1) } });
    expect(result).toMatchObject({ phase: "failed", action_required: "bridge_conflict" });
    expect(result.error).toContain("Update this app");
    expect(operations).toEqual(["verify:4242"]);
  });
  it("sends a newer independently managed bridge to this app's own update, not to that server", async () => {
    const { result, operations } = await scenario({ onlyFirst: true, initialProtocol: BRIDGE_PROTOCOL, initialBundle: REMOTE_BUNDLE_VERSION, identity: { bundle_version: String(Number(REMOTE_BUNDLE_VERSION) + 1), managed_remote: false } });
    expect(result).toMatchObject({ phase: "failed", action_required: "setup" });
    expect(result.error).toContain("Update this app");
    expect(result.error).not.toContain("its own Settings");
    expect(operations).toEqual(["verify:4242"]);
  });
  it("sends an incompatible independently managed bridge to its own Settings, not to an update", async () => {
    const { result, operations } = await scenario({ onlyFirst: true, initialProtocol: BRIDGE_PROTOCOL, initialBundle: REMOTE_BUNDLE_VERSION, identity: { bundle_version: "older", managed_remote: false } });
    expect(result).toMatchObject({ phase: "failed", action_required: "setup" });
    expect(result.error).toContain("independently managed");
    expect(operations).toEqual(["verify:4242"]);
  });
});
