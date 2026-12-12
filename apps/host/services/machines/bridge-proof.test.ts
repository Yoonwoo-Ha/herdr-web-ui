import { afterEach, describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REMOTE_BUNDLE_VERSION } from "../../../../packages/protocol/machines.ts";
import { readProcessBirth } from "../../platform/process-owner.ts";
import type { BridgeDescriptor } from "./bridge.ts";
import { bridgeTransport, provenTunnel, registeredBridge, stopRegisteredBridge } from "./bridge-proof.ts";
import { fixtureChannel } from "./machine-tunnel.fixture.ts";
import { BRIDGE_CHANNEL_GONE, MachineActionRequired } from "./machine-setup.ts";
import type { SshConnection } from "./ssh.ts";

const TOKEN = "c".repeat(64);

const stops: (() => unknown)[] = [];
afterEach(async () => { while (stops.length) await stops.pop()!(); });

describe("the rule for how a PC's bridge is reached (bridgeTransport)", () => {
  const older = String(Number(REMOTE_BUNDLE_VERSION) - 1);
  const registration = (fields: Partial<BridgeDescriptor>): BridgeDescriptor => ({ port: 18472, token: TOKEN, pid: 4242, socket_path: "/s", bridge_protocol: 1, bundle_version: REMOTE_BUNDLE_VERSION, ...fields });
  const decided = (fields: Partial<BridgeDescriptor>, channelPinned: boolean, channelBundle: boolean): string => {
    try { return bridgeTransport(registration(fields), { channelPinned, channelBundle }); }
    catch (error) { return error instanceof MachineActionRequired ? `refused:${error.action}` : (error as Error).message === BRIDGE_CHANNEL_GONE ? "refused:channel-gone" : `threw:${(error as Error).message}`; }
  };

  it("decides every case in one place: the channel when named, never a downgrade once pinned, an update where this build has one, else the fallback", () => {
    const channel = fixtureChannel(18472);
    expect([
      // a registration that names the channel: always through it
      decided({ managed_remote: true, ...channel }, false, false), decided({ managed_remote: false, ...channel }, true, true),
      // pinned to the channel, a registration without it: refused, whatever it is
      decided({ managed_remote: true }, true, false), decided({ managed_remote: true }, true, true), decided({ managed_remote: false }, true, false), decided({ managed_remote: true, bundle_version: older }, true, false),
      // a bridge this app started that this build can update with a channel bundle: updated first
      decided({ managed_remote: true }, false, true), decided({ managed_remote: true, bundle_version: older }, false, true),
      // too old for the channel and not updatable by this build: the fallback
      decided({ managed_remote: true }, false, false), decided({ managed_remote: false }, false, false), decided({ managed_remote: false, bundle_version: older }, false, true),
    ]).toEqual([
      "channel", "channel",
      "refused:channel-gone", "refused:channel-gone", "refused:channel-gone", "refused:channel-gone",
      "refused:update_bridge", "refused:update_bridge",
      "plain", "plain", "plain",
    ]);
  });

  it("requires the channel where no PC is known, so a registration without it is never forwarded to", async () => {
    let forwards = 0;
    const ssh = { forward: async () => { forwards++; return { port: 0, listening: () => true, close: async () => {} }; } } as unknown as SshConnection;
    const refusal = await provenTunnel(ssh, registration({ managed_remote: false })).then(() => null, (error: Error) => error.message);
    expect([refusal, forwards]).toEqual([BRIDGE_CHANNEL_GONE, 0]);
  });
});

describe.skipIf(process.platform !== "linux")("telling a bridge too old to prove itself from another process at its pid", () => {
  it("is the process that registered it alone, read on the PC with no token", async () => {
    const home = mkdtempSync(join(tmpdir(), "ovis-bridge-registered-"));
    const child = Bun.spawn(["sleep", "30"], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
    stops.push(() => { child.kill(); rmSync(home, { recursive: true, force: true }); });
    const reading = readProcessBirth(child.pid);
    if (reading.state !== "identified") throw new Error(`no birth read for ${child.pid}`);
    // an older bridge: its registration is in the folder older releases used, read as the fallback
    const descriptor: BridgeDescriptor = { managed_remote: true, port: 18472, token: TOKEN, pid: child.pid, birth: reading.birth, socket_path: "/home/fixture/.config/herdr/herdr.sock", bridge_protocol: 1, bundle_version: "59", legacy: true };
    const registry = join(home, ".config", "herdr-web-ui", "bridges");
    mkdirSync(registry, { recursive: true });
    writeFileSync(join(registry, createHash("sha256").update(descriptor.socket_path).digest("hex") + ".json"), JSON.stringify(descriptor));
    const commands: string[] = [];
    const ssh = { run: async (script: string) => { commands.push(script); return Bun.$`sh -c ${script}`.env({ ...process.env, HOME: home }).nothrow().text(); } } as unknown as SshConnection;
    expect(await registeredBridge(ssh, "posix", descriptor)).toBe(true);
    // another birth at that pid: a process that took it after the bridge ended
    const [boot, ticks] = reading.birth.value.split(":");
    expect(await registeredBridge(ssh, "posix", { ...descriptor, birth: { ...reading.birth, value: `${boot}:${Number(ticks) + 1}` } })).toBe(false);
    // a pid its registration does not name
    expect(await registeredBridge(ssh, "posix", { ...descriptor, pid: process.pid })).toBe(false);
    // no recorded birth: nothing tells it from a process that took its pid, so nothing is even asked
    const asked = commands.length;
    const { birth: _, ...birthless } = descriptor;
    expect(await registeredBridge(ssh, "posix", birthless)).toBe(false);
    expect(commands.length).toBe(asked);
    expect(commands.join("\n")).not.toContain(TOKEN);
  });

  it("stops the bridge through a handle bound to the process it checked, and leaves another process at that pid running", async () => {
    const spawn = () => Bun.spawn(["sleep", "30"], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
    const bridge = spawn(), other = spawn();
    stops.push(() => { bridge.kill(); other.kill(); });
    const birthOf = (pid: number) => {
      const reading = readProcessBirth(pid);
      if (reading.state !== "identified") throw new Error(`no birth read for ${pid}`);
      return reading.birth;
    };
    const commands: string[] = [];
    // the PC's newly installed server, as this checkout's remote entry
    const entry = join(import.meta.dir, "../../remote-entry.ts");
    const ssh = { run: async (script: string) => {
      commands.push(script);
      return Bun.$`sh -c ${script.replace(/^"\$HOME\/[^"]+\/ovis-server" remote /, `"${process.execPath}" "${entry}" `)}`.nothrow().text();
    } } as unknown as SshConnection;
    const registration: BridgeDescriptor = { managed_remote: true, port: 18472, token: TOKEN, pid: bridge.pid, birth: birthOf(bridge.pid), socket_path: "/s", bridge_protocol: 1, bundle_version: "59" };
    // the bridge's registration, its pid now another process's, which started later: what a pid taken after the bridge
    // ended looks like (two processes started in the same clock tick share a birth, so the later one is written out)
    const [boot, ticks] = birthOf(other.pid).value.split(":");
    expect(await stopRegisteredBridge(ssh, "posix", { ...registration, pid: other.pid, birth: { platform: "linux", value: `${boot}:${Number(ticks) - 1}` } }, "linux-x64")).toBe(false);
    expect([other.exitCode, other.signalCode, other.killed]).toEqual([null, null, false]);
    expect(() => process.kill(other.pid, 0)).not.toThrow();
    // no recorded birth: never stopped, and nothing is run on the PC
    const asked = commands.length;
    const { birth: _, ...birthless } = registration;
    expect(await stopRegisteredBridge(ssh, "posix", birthless, "linux-x64")).toBe(false);
    expect(await stopRegisteredBridge(ssh, "posix", { ...registration, birth: { platform: "win32", value: "1" } }, "linux-x64")).toBe(false);
    // a Mac has no handle bound to a process to stop it through: nothing is run there
    expect(await stopRegisteredBridge(ssh, "posix", registration, "darwin-arm64")).toBe(false);
    // one read from the folder older releases used is never stopped from here, its birth recorded or not
    expect(await stopRegisteredBridge(ssh, "posix", { ...registration, legacy: true }, "linux-x64")).toBe(false);
    expect(commands.length).toBe(asked);
    expect(bridge.exitCode).toBeNull();
    expect(await stopRegisteredBridge(ssh, "posix", registration, "linux-x64")).toBe(true);
    await bridge.exited;
    expect([bridge.signalCode, other.exitCode]).toEqual(["SIGTERM", null]);
    // never a signal by the pid's number alone
    expect(commands.every((command) => command.includes(" remote --stop-pinned "))).toBe(true);
    expect(commands.join("\n")).not.toMatch(/\bkill\b/);
    expect(commands.join("\n")).not.toContain(TOKEN);
  });
});
