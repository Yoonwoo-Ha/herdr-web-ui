import { afterEach, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "../index.ts";
import { SafetyLog } from "./safety-log.ts";

const roots: string[] = [];
const servers = new Set<ReturnType<typeof createServer>>();
const posix = test.skipIf(process.platform === "win32");
const past = new Date(Date.now() - 86400000).toISOString();
const future = Date.now() + 3 * 86400000;
const folder = () => { const path = mkdtempSync(join(tmpdir(), "sibling-start-")); roots.push(path); return path; };
const put = (dir: string, file: string, value: unknown) => writeFileSync(join(dir, file), JSON.stringify(value), { mode: 0o600 });
const key = () => generateKeyPairSync("ec", { namedCurve: "prime256v1" }).publicKey.export({ format: "der", type: "spki" }).toString("base64url");
const phone = () => ({ id: "1".repeat(16), role: "drive", label: "Phone", token_hash: "c".repeat(64), relay_public_key: key(), created_at: past, last_seen_at: null });
function start(stateDir: string, siblingStateDir?: string) {
  const server = createServer({ stateDir, ...(siblingStateDir ? { siblingStateDir } : {}), accountOpensAll: true, port: 0, hostname: "127.0.0.1", tailscaleOwner: null, sidecar: false, machines: false });
  servers.add(server);
  return { devices: server.context.services.devices, stop() { server.stop(); servers.delete(server); } };
}
afterEach(() => {
  for (const server of servers) server.stop();
  servers.clear();
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

posix("ordinary boot keeps an independently readable sibling Lock on a later standalone start", () => {
  const active = folder(), sibling = folder();
  expect(SafetyLog.open(sibling).appendLock({ account: "test" }).outcome).toBe("applied");
  put(sibling, "devices.json", false);
  start(active, sibling).stop();
  start(active);
  expect(SafetyLog.open(active).state().locked).toBe(true);
});

posix("ordinary boot keeps an independently readable sibling Revoke on a later standalone start", () => {
  const active = folder(), sibling = folder(), row = phone();
  put(active, "devices.json", { gate_closed_at: past, devices: [row] });
  put(sibling, "devices.json", false);
  put(sibling, "account-tombstones.json", { v: 1, tombstones: [{ key: row.relay_public_key, account: "", removed_at: past, record_id: "local" }] });
  start(active, sibling).stop();
  expect(start(active).devices.hasKey(row.relay_public_key)).toBe(false);
});

posix("ordinary boot leaves a damaged sibling pending tombstone file to the sibling", () => {
  const active = folder(), sibling = folder(), row = phone();
  put(active, "devices.json", { gate_closed_at: past, devices: [row] });
  put(sibling, "devices.json", { gate_closed_at: past, devices: [row] });
  put(sibling, "account-tombstones.pending.json", false);
  const { devices } = start(active, sibling);
  expect(devices.accountError).toBeNull();
  expect(devices.hasKey(row.relay_public_key)).toBe(true);
});

posix("ordinary boot uses the surviving pairing time when twin rows disagree", () => {
  const active = folder(), sibling = folder(), row = phone();
  put(active, "devices.json", { gate_closed_at: past, devices: [row] });
  put(sibling, "devices.json", { gate_closed_at: past, devices: [{ ...row, created_at: new Date(future).toISOString() }] });
  const { devices } = start(active, sibling);
  expect(devices.list(null).find(d => d.id === row.id)?.created_at).toBe(past);
  expect(devices.accountError).toBeNull();
});

posix("ordinary boot publishes readable tombstones independently of registry merging", () => {
  const active = folder(), sibling = folder();
  const removal = { key: key(), account: "previous", record_id: "local", removed_at: past };
  put(sibling, "account-tombstones.json", { v: 1, tombstones: [removal] });
  put(sibling, "devices.json", false);
  start(active, sibling).stop();
  expect(JSON.parse(readFileSync(join(active, "account-tombstones.json"), "utf8")).tombstones).toContainEqual(removal);
});

posix("ordinary boot checks the active folder's pending tombstones, not the sibling's", () => {
  const active = folder(), sibling = folder();
  put(sibling, "account-tombstones.pending.json", false);
  const ordinary = start(active, sibling);
  expect(ordinary.devices.accountError).toBeNull();
  ordinary.stop();
  expect(start(sibling).devices.accountError).toContain("account-tombstones.pending.json");
});
