import { afterEach, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "../index.ts";
import { defaultStateDir } from "../platform/update-state.ts";
import { siblingStateDir } from "../services/state-merge.ts";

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
  return { devices: server.context.services.devices, async stop() { await server.stop(); servers.delete(server); } };
}
afterEach(async () => {
  for (const server of servers) await server.stop();
  servers.clear();
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});


posix("ordinary boot keeps an independently readable sibling Revoke on a later standalone start", async () => {
  const active = folder(), sibling = folder(), row = phone();
  put(active, "devices.json", { gate_closed_at: past, devices: [row] });
  put(sibling, "devices.json", false);
  put(sibling, "account-tombstones.json", { v: 1, tombstones: [{ key: row.relay_public_key, account: "", removed_at: past, record_id: "local" }] });
  await start(active, sibling).stop();
  expect(start(active).devices.hasKey(row.relay_public_key)).toBe(false);
});

posix("ordinary boot leaves a damaged sibling pending tombstone file to the sibling", () => {
  const active = folder(), sibling = folder(), row = phone();
  put(active, "devices.json", { gate_closed_at: past, devices: [row] });
  put(sibling, "devices.json", { gate_closed_at: past, devices: [row] });
  put(sibling, "account-tombstones.pending.json", false);
  const { devices } = start(active, sibling);
  expect(devices.accountError).toContain("account-tombstones.pending.json");
  expect(devices.sessionRow(row.id)).toBeNull();
});

posix("ordinary boot uses the surviving pairing time when twin rows disagree", () => {
  const active = folder(), sibling = folder(), row = phone();
  put(active, "devices.json", { gate_closed_at: past, devices: [row] });
  put(sibling, "devices.json", { gate_closed_at: past, devices: [{ ...row, created_at: new Date(future).toISOString() }] });
  const { devices } = start(active, sibling);
  expect(devices.list(null).find(d => d.id === row.id)?.created_at).toBe(past);
  expect(devices.accountError).toBeNull();
});

posix("ordinary boot publishes readable tombstones independently of registry merging", async () => {
  const active = folder(), sibling = folder();
  const removal = { key: key(), account: "previous", record_id: "local", removed_at: past };
  put(sibling, "account-tombstones.json", { v: 1, tombstones: [removal] });
  put(sibling, "devices.json", false);
  await start(active, sibling).stop();
  expect(JSON.parse(readFileSync(join(active, "account-tombstones.json"), "utf8")).tombstones).toContainEqual(removal);
});

posix("an unreadable local Revoke file prevents account admission in either folder", async () => {
  const active = folder(), sibling = folder();
  put(sibling, "account-tombstones.pending.json", false);
  const ordinary = start(active, sibling);
  expect(ordinary.devices.failsClosed).toBe(true);
  expect(ordinary.devices.accountError).toContain("account-tombstones.pending.json");
  await ordinary.stop();
  const damaged = start(sibling).devices;
  expect(damaged.failsClosed).toBe(true);
  expect(damaged.error ?? damaged.accountError).toContain("account-tombstones.pending.json");
});

/** An install under a config home of its own, whose every start asks anew which folder it uses, as `serve` does. */
function install(used: "ovis" | "herdr-web-ui") {
  const config = folder(), env = { XDG_CONFIG_HOME: config };
  const next = join(config, "ovis"), legacy = join(config, "herdr-web-ui");
  mkdirSync(join(config, used), { mode: 0o700 });
  // every start's bridge registers there for the phone apps of older releases (services/machines/bridge.ts)
  mkdirSync(join(legacy, "bridges"), { recursive: true, mode: 0o700 });
  const boot = async (during = (_dir: string): void => {}): Promise<string> => {
    const dir = defaultStateDir(env), server = start(dir, siblingStateDir(dir, env) ?? undefined);
    during(dir);
    await server.stop();
    return dir;
  };
  return { next, legacy, boot };
}

posix("an install stays in its folder over restarts, with devices, blocks and waiting removals the merge copies to the other", async () => {
  const { next, legacy, boot } = install("ovis");
  expect(await boot(dir => {
    put(dir, "devices.json", { gate_closed_at: past, devices: [phone()] });
    put(dir, "preferences.json", { settings: {} });
    put(dir, "tailnet-nodes.json", { v: 1, nodes: [{ id: "nTESTNODE1CNTRL", hostname: "phone", login: null, seen_at: past, blocked: true, changed_at: past }] });
    put(dir, "account-pending.json", [{ kind: "remove", id: "r1" }]);
  })).toBe(next);
  expect(await boot()).toBe(next);
  const copied = readdirSync(legacy);
  for (const file of ["account-pending.json", "tailnet-nodes.json", "devices.json"]) expect(copied).toContain(file);
  expect(readFileSync(join(legacy, "devices.json"), "utf8")).not.toBe(readFileSync(join(next, "devices.json"), "utf8"));
  expect(await boot(dir => put(dir, "devices.json", { gate_closed_at: past, devices: [phone(), { ...phone(), id: "2".repeat(16) }] }))).toBe(next);
  for (let again = 0; again < 3; again++) expect(await boot()).toBe(next);
});

posix("an install whose state never moved stays in its old folder over restarts", async () => {
  const { next, legacy, boot } = install("herdr-web-ui");
  put(legacy, "devices.json", { gate_closed_at: past, devices: [phone()] });
  mkdirSync(next, { mode: 0o700 });
  for (let again = 0; again < 4; again++) expect(await boot()).toBe(legacy);
});
