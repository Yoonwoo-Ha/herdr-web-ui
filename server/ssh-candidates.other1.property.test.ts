import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fc } from "../shared/property.test-helpers.ts";
import { sshCandidates } from "./ssh-candidates.ts";

const subnet = fc.integer({ min: 1, max: 254 });
const peer = (name: string, ip: string) => ({ DNSName: `${name}.tail.ts.net.`, UserID: 1, Online: true, OS: "linux", TailscaleIPs: [ip] });

async function listing(config: string, tailnet: object, dns: Readonly<Record<string, string[]>> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "ovis-ssh-property-"));
  try {
    writeFileSync(join(dir, "config"), config);
    const status = JSON.stringify({ BackendState: "Running", Self: { UserID: 1 }, Peer: tailnet });
    return await sshCandidates({ sshDir: dir, home: dir, readStatus: async () => status, resolve: async (host) => dns[host] ?? [] });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a reused alias claims the peer at HostName, not the peer it used to name (#3318)", async () => {
  await fc.assert(fc.asyncProperty(subnet, fc.boolean(), async (n, flipped) => {
    const ips = [`100.64.${n}.1`, `100.64.${n}.2`];
    const target = `100.64.${n}.${flipped ? 1 : 2}`;
    const stale = flipped ? "desk" : "lab";
    const actual = flipped ? "lab" : "desk";
    const entries = await listing(`Host ${stale}\n  HostName ${target}\n`, { a: peer("lab", ips[0] ?? ""), b: peer("desk", ips[1] ?? "") });
    expect(entries.map(({ source, tailnet }) => [source, tailnet])).toEqual([
      ["ssh_config", `${actual}.tail.ts.net`], ["tailscale", `${stale}.tail.ts.net`],
    ]);
  }));
});

test("an alias with a wildcard HostName claims the peer reached by that name's addresses (#3343)", async () => {
  await fc.assert(fc.asyncProperty(subnet, async (n) => {
    const ip = `100.64.${n}.1`;
    const alias = `alias-${n}`;
    const host = `${alias}.example`;
    const entries = await listing(`Host ${alias}\nHost *\n  HostName %h.example\n`, { a: peer("lab", ip) }, { [host]: [ip] });
    expect(entries.map(({ destination, source, tailnet }) => [destination, source, tailnet]))
      .toEqual([[alias, "ssh_config", "lab.tail.ts.net"]]);
  }));
});

test("a jump host never lets an SSH alias take the place of a tailnet peer (#3362)", async () => {
  await fc.assert(fc.asyncProperty(subnet, async (n) => {
    const ip = `100.64.${n}.1`;
    const entries = await listing(`Host work-${n}\n  HostName ${ip}\n  ProxyJump gateway-${n}\n`, { a: peer("lab", ip) });
    expect(entries.map(({ source, tailnet }) => [source, tailnet])).toEqual([
      ["ssh_config", undefined], ["tailscale", "lab.tail.ts.net"],
    ]);
  }));
});
