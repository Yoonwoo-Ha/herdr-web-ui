import { afterEach, spyOn } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, type PathLike, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { exportAccountKey } from "../../../../packages/crypto/account-records.ts";
import type { AccountRowSource } from "../../account/account-devices.ts";
import { privateStateFs } from "../../platform/private-state.ts";
import type { StoredDevice } from "./device-registry.ts";

export interface Key { keys: CryptoKeyPair; spki: string }

export async function key(): Promise<Key> {
  const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  return { keys, spki: await exportAccountKey(keys.publicKey) };
}

export const publicKey = async () => (await key()).spki;
export const hash = (token: string) => createHash("sha256").update(token).digest("hex");
export const registryFile = (dir: string) => JSON.parse(readFileSync(join(dir, "devices.json"), "utf8")) as {
  gate_closed_at: string | null; devices: StoredDevice[];
};
export const rowOnDisk = (dir: string, id: string) => registryFile(dir).devices.find(row => row.id === id);
export const registry = (dir: string, devices: StoredDevice[], gate: string | null = devices[0]?.created_at ?? null) =>
  writeFileSync(join(dir, "devices.json"), JSON.stringify({ gate_closed_at: gate, devices }), { mode: 0o600 });

export const unreadableRows = {
  blocked: () => "account rows unreadable", missing: () => false, rows: () => [], row: () => null, rowsByKey: () => [],
} as unknown as AccountRowSource;

interface WriteOptions {
  log?: string[];
  fail?: ReadonlySet<string>;
  /** Count writes from when the number is set, then fail just that write. */
  failNth?: Map<string, number>;
}

/** Keep a suite's test directories and spies local, including when several suites run in one process. */
export function useDeviceFiles(prefix: string) {
  const dirs: string[] = [];
  const restores: (() => void)[] = [];
  afterEach(() => {
    for (const restore of restores.splice(0).reverse()) restore();
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  const folder = () => {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    dirs.push(dir);
    return dir;
  };

  // A second recorder in one test replaces the first instead of delegating to it.
  const rename = privateStateFs.renameSync;
  function recordWrites({ log = [], fail, failNth }: WriteOptions = {}) {
    const spy = spyOn(privateStateFs, "renameSync").mockImplementation((from: PathLike, to: PathLike) => {
      const file = basename(String(to));
      const left = failNth?.get(file);
      if (failNth && left !== undefined) {
        if (left === 1) failNth.delete(file);
        else failNth.set(file, left - 1);
      }
      if (fail?.has(file) || left === 1) {
        log.push(`fail ${file}`);
        throw Object.assign(new Error(`EIO: planted write failure, ${file}`), { code: "EIO" });
      }
      rename(from, to);
      log.push(`write ${file}`);
    });
    restores.push(() => spy.mockRestore());
    return log;
  }

  function quiet(level: "error" | "warn") {
    const lines: string[] = [];
    const spy = spyOn(console, level).mockImplementation((...args: unknown[]) => { lines.push(args.map(String).join(" ")); });
    restores.push(() => spy.mockRestore());
    return lines;
  }

  return { folder, recordWrites, quiet, restores };
}
