import { describe, expect, it } from "bun:test";
import { readFirewall, windowsFirewallScript, type FirewallProbe } from "./firewall.ts";

/** A PC whose commands answer from `answers` (by the command's words) and whose files are `files`; anything else cannot run. */
function pc(platform: NodeJS.Platform, answers: Record<string, { code: number; stdout: string }>, files: Record<string, string> = {}, program = "/opt/ovis/bun"): FirewallProbe & { ran: string[] } {
  const ran: string[] = [];
  return {
    platform, program, ran,
    run: async (cmd) => { ran.push(cmd.join(" ")); return answers[cmd.join(" ")] ?? null; },
    read: (path) => files[path] ?? null,
    interfaceOf: (address) => address === "192.168.0.10" ? "enp5s0" : null,
  };
}

const FW = "/usr/libexec/ApplicationFirewall/socketfilterfw";

describe("a Linux PC's firewall", () => {
  const running = { "firewall-cmd --state": { code: 0, stdout: "running\n" }, "firewall-cmd --get-default-zone": { code: 0, stdout: "public\n" } };
  const home = { ...running, "firewall-cmd --get-zone-of-interface=enp5s0": { code: 0, stdout: "home\n" } };
  const lan = ["192.168.0.10"];

  it("is blocking a port firewalld has not opened in the home network adapter's zone, and names the command that opens it there for good", async () => {
    expect(await readFirewall(7319, pc("linux", { ...home, "firewall-cmd --zone=home --query-port=7319/tcp": { code: 1, stdout: "no\n" } }), lan)).toEqual({
      state: "blocked", port: 7319, command: "sudo firewall-cmd --zone=home --add-port=7319/tcp && sudo firewall-cmd --permanent --zone=home --add-port=7319/tcp" });
  });

  it("asks firewalld's default zone about an adapter in no zone", async () => {
    const answers = { ...running, "firewall-cmd --get-zone-of-interface=enp5s0": { code: 2, stdout: "no zone\n" }, "firewall-cmd --zone=public --query-port=7319/tcp": { code: 1, stdout: "no\n" } };
    expect((await readFirewall(7319, pc("linux", answers), lan))?.command).toBe("sudo firewall-cmd --zone=public --add-port=7319/tcp && sudo firewall-cmd --permanent --zone=public --add-port=7319/tcp");
  });

  it("is in no way of a port firewalld has opened, or of an adapter in its trusted zone", async () => {
    expect(await readFirewall(7319, pc("linux", { ...home, "firewall-cmd --zone=home --query-port=7319/tcp": { code: 0, stdout: "yes\n" } }), lan)).toBeNull();
    expect(await readFirewall(7319, pc("linux", { ...running, "firewall-cmd --get-zone-of-interface=enp5s0": { code: 0, stdout: "trusted\n" } }), lan)).toBeNull();
  });

  it("may be blocking when firewalld runs and will not say", async () => {
    expect((await readFirewall(7319, pc("linux", home), lan))?.state).toBe("maybe");
    expect(await readFirewall(7319, pc("linux", { "firewall-cmd --state": { code: 0, stdout: "running\n" } }), lan)).toEqual({
      state: "maybe", port: 7319, command: "sudo firewall-cmd --add-port=7319/tcp && sudo firewall-cmd --permanent --add-port=7319/tcp" });
  });

  it("may be blocking when ufw is on and drops what no rule lets in: its rules are root's to read", async () => {
    const files = { "/etc/ufw/ufw.conf": "# comment\nENABLED=yes\nLOGLEVEL=low\n", "/etc/default/ufw": "IPV6=yes\nDEFAULT_INPUT_POLICY=\"DROP\"\n" };
    expect(await readFirewall(7320, pc("linux", {}, files))).toEqual({ state: "maybe", port: 7320, command: "sudo ufw allow 7320/tcp" });
    expect((await readFirewall(7319, pc("linux", {}, { ...files, "/etc/default/ufw": "DEFAULT_INPUT_POLICY=\"REJECT\"\n" })))?.state).toBe("maybe");
  });

  it("is in no way when ufw is off, lets everything in, or is not there", async () => {
    expect(await readFirewall(7319, pc("linux", {}, { "/etc/ufw/ufw.conf": "ENABLED=no\n", "/etc/default/ufw": "DEFAULT_INPUT_POLICY=\"DROP\"\n" }))).toBeNull();
    expect(await readFirewall(7319, pc("linux", {}, { "/etc/ufw/ufw.conf": "ENABLED=yes\n", "/etc/default/ufw": "DEFAULT_INPUT_POLICY=\"ACCEPT\"\n" }))).toBeNull();
    expect(await readFirewall(7319, pc("linux", {}))).toBeNull();
  });
});

describe("a Mac's firewall", () => {
  const on = { [`${FW} --getglobalstate`]: { code: 0, stdout: "Firewall is enabled. (State = 1)\n" }, [`${FW} --getblockall`]: { code: 0, stdout: "Firewall has block all state set to disabled.\n" } };

  it("is in no way when it is off", async () => {
    const mac = pc("darwin", { [`${FW} --getglobalstate`]: { code: 0, stdout: "Firewall is disabled. (State = 0)\n" } });
    expect(await readFirewall(7319, mac)).toBeNull();
    expect(mac.ran).toEqual([`${FW} --getglobalstate`]);
  });

  it("is blocking everything when it blocks all incoming connections, and names the switch that lets them in with this program allowed", async () => {
    const allow = `sudo ${FW} --add '/opt/ovis/bun' && sudo ${FW} --unblockapp '/opt/ovis/bun'`;
    expect(await readFirewall(7319, pc("darwin", { ...on, [`${FW} --getblockall`]: { code: 0, stdout: "Firewall has block all state set to enabled.\n" } })))
      .toEqual({ state: "blocked", port: 7319, command: `sudo ${FW} --setblockall off && ${allow}` });
    expect((await readFirewall(7319, pc("darwin", { [`${FW} --getglobalstate`]: { code: 0, stdout: "Firewall is blocking all non-essential incoming connections. (State = 2)\n" } })))?.command)
      .toBe(`sudo ${FW} --setblockall off && ${allow}`);
  });

  it("is blocking this program, which it names quoted, and is in no way once it lets the program in", async () => {
    const program = "/Users/a b/Ovis's/bun";
    expect(await readFirewall(7319, pc("darwin", { ...on, [`${FW} --getappblocked ${program}`]: { code: 0, stdout: `Incoming connection to ${program} is blocked.\n` } }, {}, program))).toEqual({
      state: "blocked", port: 7319, command: `sudo ${FW} --add '/Users/a b/Ovis'\\''s/bun' && sudo ${FW} --unblockapp '/Users/a b/Ovis'\\''s/bun'` });
    expect(await readFirewall(7319, pc("darwin", { ...on, [`${FW} --getappblocked ${program}`]: { code: 0, stdout: `Incoming connection to ${program} is permitted.\n` } }, {}, program))).toBeNull();
  });

  it("may be blocking a program it does not list yet: macOS asks, or lets a signed one in", async () => {
    expect((await readFirewall(7319, pc("darwin", { ...on, [`${FW} --getappblocked /opt/ovis/bun`]: { code: 0, stdout: "The application is not part of the firewall\n" } })))?.state).toBe("maybe");
  });
});

describe("a Windows PC's firewall", () => {
  const windows = (stdout: string | null): FirewallProbe => ({ platform: "win32", program: "C:\\Ovis\\bun.exe", run: async () => stdout === null ? null : { code: 0, stdout }, read: () => null, interfaceOf: () => null });
  const command = "New-NetFirewallRule -DisplayName \"Ovis direct connection\" -Direction Inbound -Protocol TCP -LocalPort 7319 -Action Allow";

  it("says what PowerShell found, with the rule that opens the port, removing this program's block rules first since they win over it", async () => {
    expect(await readFirewall(7319, windows("blocked\r\n"))).toEqual({ state: "blocked", port: 7319,
      command: `Get-NetFirewallApplicationFilter -Program 'C:\\Ovis\\bun.exe' | Get-NetFirewallRule | Where-Object { $_.Direction -eq 'Inbound' -and $_.Action -eq 'Block' } | Remove-NetFirewallRule; ${command}` });
    expect(await readFirewall(7319, windows("maybe\r\n"))).toEqual({ state: "maybe", port: 7319, command });
    expect(await readFirewall(7319, windows("open\r\n"))).toBeNull();
    expect(await readFirewall(7319, windows(null))).toBeNull();
  });

  it("asks about this program by a quoted name, and about the port", () => {
    const script = windowsFirewallScript(7319, "C:\\O'vis\\bun.exe");
    expect(script).toContain("$program = 'C:\\O''vis\\bun.exe'");
    expect(script).toContain("@($_.LocalPort) -contains '7319'");
  });
});

it("is in no way on a system it cannot read", async () => {
  expect(await readFirewall(7319, pc("freebsd", {}))).toBeNull();
});
