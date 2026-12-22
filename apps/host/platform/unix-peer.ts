import { readdirSync, readlinkSync } from "node:fs";

/** A socket inode as `ss` prints it. The `ss` of iproute2 6.1 (Ubuntu 24.04) prints it as a signed 32-bit
 * number, so past 2^31 inode 2154015387 reads -2140951909; /proc/net/unix always prints it unsigned. */
export const ssInode = (printed: string) => (BigInt(printed) & 0xffffffffn).toString();

/** The descriptors `pid` has open, each with the file it names, or null when they cannot be listed. */
export function descriptorTargets(pid: number): Map<string, string> | null {
  let descriptors: string[];
  try { descriptors = readdirSync(`/proc/${pid}/fd`); } catch { return null; }
  if (descriptors.length > 512) return null;
  const targets = new Map<string, string>();
  for (const descriptor of descriptors) {
    try { targets.set(descriptor, readlinkSync(`/proc/${pid}/fd/${descriptor}`)); } catch { return null; }
  }
  return targets;
}

export const socketInodes = (targets: ReadonlyMap<string, string>) =>
  new Set([...targets.values()].flatMap((target) => /^socket:\[(\d+)\]$/.exec(target)?.[1] ?? []));
export const sameDescriptors = (before: ReadonlyMap<string, string>, after: ReadonlyMap<string, string> | null) =>
  after !== null && after.size === before.size && [...before].every(([descriptor, target]) => after.get(descriptor) === target);

/** What a macOS tool prints within 3 s, or null when it fails. */
async function printed(command: string[]): Promise<string | null> {
  try {
    const child = Bun.spawn(command, { stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 3000 });
    const text = await new Response(child.stdout).text();
    return await child.exited === 0 ? text : null;
  } catch { return null; }
}

/**
 * The kernel's address of the one socket bound at `path`, if `pid` has it open: macOS, which has no /proc. `netstat` lists
 * every unix socket. One accepted from the listener carries its path too, but only the bound one has a vnode ("Inode").
 * `lsof` says which sockets a process of this user has open, by the same addresses.
 */
export async function darwinListener(path: string, pid: number): Promise<string | null> {
  const [sockets, open] = await Promise.all([
    printed(["/usr/sbin/netstat", "-anf", "unix"]),
    printed(["/usr/sbin/lsof", "-nPbw", "-a", "-p", String(pid), "-u", String(process.geteuid?.()), "-U", "-Fdn"]),
  ]);
  if (sockets === null || open === null) return null;
  const bound: bigint[] = [];
  for (const line of sockets.split("\n")) {
    const row = /^\s*([0-9a-f]+)\s+stream\s+\d+\s+\d+\s+([0-9a-f]+)\s+[0-9a-f]+\s+[0-9a-f]+\s+[0-9a-f]+\s(\/.*)$/.exec(line);
    if (row && row[3] === path && !/^0+$/.test(row[2]!)) bound.push(BigInt(`0x${row[1]}`));
  }
  const [listener] = bound;
  if (listener === undefined || bound.length !== 1) return null;
  let address: string | undefined;
  for (const line of open.split("\n")) {
    if (line.startsWith("f")) address = undefined;
    else if (/^d0x[0-9a-f]+$/.test(line)) address = line.slice(1);
    else if (line === `n${path}` && address !== undefined && BigInt(address) === listener) return address;
  }
  return null;
}
