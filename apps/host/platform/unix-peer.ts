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
