import { afterEach, describe, expect, it } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportPublicKey, generateKeyPair } from "../../../../packages/mux/relay-e2ee.ts";
import { deriveServerId } from "../../../../packages/crypto/relay-server-proof.ts";
import { toBase64Url } from "../../../../packages/crypto/base64url.ts";
import { deleteLegacyRelayPc, readLegacyRelayPcs, readLegacyRelayPcsSnapshot } from "./legacy-relay-pcs.ts";
import { MachineManager } from "./machines.ts";
import { handleMachineRequest } from "../../routes/machine-api.ts";
import type { PushService } from "../notify/push-payload.ts";
import type { CompletionTracker } from "../../panes/completion.ts";

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => { while (cleanup.length) await cleanup.pop()?.(); });

function tempStateDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "ovis-legacy-relay-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function seedLegacyPc(stateDir: string, id: string, name: string) {
  const serverKeys = generateKeyPair();
  const serverPublicKey = exportPublicKey(serverKeys.publicKey);
  const serverId = deriveServerId(serverKeys.publicKey);
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const pkcs8 = toBase64Url(new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey)));
  const spki = toBase64Url(new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey)));
  const keyDir = join(stateDir, "relay-pcs");
  mkdirSync(keyDir, { recursive: true, mode: 0o700 });
  writeFileSync(join(keyDir, `${id}.json`), JSON.stringify({
    v: 1,
    offer: { v: 1, server_id: serverId, server_public_key: serverPublicKey, relay: "wss://relay.ovis.sh", name },
    device_id: "0123456789abcdef",
    label: "Ovis on old-host",
    public_spki: spki,
    private_pkcs8: pkcs8,
    direct: ["ws://192.168.1.50:7319"],
  }), { mode: 0o600 });
  const indexPath = join(stateDir, "relay-pcs.json");
  const existing = existsSync(indexPath) ? JSON.parse(readFileSync(indexPath, "utf8")) as unknown[] : [];
  existing.push({ id, name, kind: "relay", relay: { server_id: serverId, relay: "wss://relay.ovis.sh" }, enabled: true, snapshot: null });
  writeFileSync(indexPath, JSON.stringify(existing), { mode: 0o600 });
  return { id, name, serverId, serverPublicKey, spki, pkcs8 };
}

describe("legacy host-stored relay PCs migration", () => {
  it("reads valid legacy entries, rejects symlinks and bad IDs, and deletes entries cleanly", async () => {
    const dir = tempStateDir();
    const first = await seedLegacyPc(dir, "legacy-pc-1", "Lab Linux");
    const second = await seedLegacyPc(dir, "legacy-pc-2", "Home Mac");

    // Plant a symlink inside relay-pcs/ and ensure it is ignored.
    const outside = join(dir, "outside.json");
    writeFileSync(outside, readFileSync(join(dir, "relay-pcs", "legacy-pc-1.json"), "utf8"), { mode: 0o600 });
    symlinkSync(outside, join(dir, "relay-pcs", "evil-link.json"));

    const pcs = readLegacyRelayPcs(dir);
    expect(pcs.map((p) => p.id).sort()).toEqual(["legacy-pc-1", "legacy-pc-2"]);
    expect(pcs.find((p) => p.id === "legacy-pc-1")).toMatchObject({
      name: "Lab Linux",
      server_id: first.serverId,
      server_public_key: first.serverPublicKey,
      device_id: "0123456789abcdef",
      public_spki: first.spki,
      private_pkcs8: first.pkcs8,
      direct: ["ws://192.168.1.50:7319"],
    });

    // Reject path traversal IDs.
    expect(deleteLegacyRelayPc(dir, "../outside")).toEqual({ removed: false, remaining: 2 });

    // Remove the first entry: second remains and relay-pcs.json shrinks.
    expect(deleteLegacyRelayPc(dir, "legacy-pc-1")).toEqual({ removed: true, remaining: 1 });
    expect(existsSync(join(dir, "relay-pcs", "legacy-pc-1.json"))).toBe(false);
    expect(readLegacyRelayPcs(dir).map((p) => p.id)).toEqual([second.id]);

    // Remove the symlink manually then remove the second entry: relay-pcs.json and empty relay-pcs/ are cleaned up.
    rmSync(join(dir, "relay-pcs", "evil-link.json"));
    expect(deleteLegacyRelayPc(dir, "legacy-pc-2")).toEqual({ removed: true, remaining: 0 });
    expect(existsSync(join(dir, "relay-pcs.json"))).toBe(false);
    expect(existsSync(join(dir, "relay-pcs"))).toBe(false);
  });

  it("leaves the index and its files alone when the legacy folder is a directory link", async () => {
    const dir = tempStateDir();
    const backup = tempStateDir();
    const pc = await seedLegacyPc(backup, "legacy-backup", "Desk");
    const index = join(dir, "relay-pcs.json");
    writeFileSync(index, readFileSync(join(backup, "relay-pcs.json")), { mode: 0o600 });
    symlinkSync(join(backup, "relay-pcs"), join(dir, "relay-pcs"), "junction");
    expect(readLegacyRelayPcsSnapshot(dir)).toEqual({ pcs: [], complete: false });
    expect(deleteLegacyRelayPc(dir, pc.id).failed).toBe(true);
    expect(deleteLegacyRelayPc(dir).failed).toBe(true);
    expect(existsSync(index)).toBe(true);
    expect(readLegacyRelayPcs(backup).map(row => row.id)).toEqual([pc.id]);
  });

  it("restricts GET and DELETE /api/machines/legacy-relay strictly to the local owner window", async () => {
    const dir = tempStateDir();
    const seeded = await seedLegacyPc(dir, "legacy-pc-1", "Lab Linux");
    const manager = new MachineManager(dir, {} as PushService, {} as CompletionTracker, async () => { throw new Error("isolated local offline"); });
    cleanup.push(() => manager.stop());

    const getReq = () => new Request("http://127.0.0.1:7317/api/machines/legacy-relay", {
      headers: { origin: "http://127.0.0.1:7317" },
    });
    const delReq = () => new Request("http://127.0.0.1:7317/api/machines/legacy-relay/legacy-pc-1", {
      method: "DELETE",
      headers: { origin: "http://127.0.0.1:7317", "x-herdr-machine": "1", "x-herdr-update": "1" },
    });

    // Remote/relayed owner, non-owner, watch-only, and cross-origin callers are all refused.
    expect((await handleMachineRequest(getReq(), manager, { owner: true, ownWindow: false })).status).toBe(403);
    expect((await handleMachineRequest(getReq(), manager, { owner: false, ownWindow: true })).status).toBe(403);
    expect((await handleMachineRequest(getReq(), manager, { owner: true, ownWindow: true, readOnly: true })).status).toBe(403);
    expect((await handleMachineRequest(new Request("http://127.0.0.1:7317/api/machines/legacy-relay", {
      headers: { origin: "https://evil.example" },
    }), manager, { owner: true, ownWindow: true })).status).toBe(403);
    expect((await handleMachineRequest(delReq(), manager, { owner: true, ownWindow: false })).status).toBe(403);

    // Local ownWindow owner reads and deletes cleanly.
    const listed = await handleMachineRequest(getReq(), manager, { owner: true, ownWindow: true });
    expect(listed.status).toBe(200);
    expect(await listed.json()).toMatchObject({ pcs: [{ id: seeded.id, server_id: seeded.serverId }] });

    const deleted = await handleMachineRequest(delReq(), manager, { owner: true, ownWindow: true });
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toEqual({ removed: true, remaining: 0 });
    expect(existsSync(join(dir, "relay-pcs.json"))).toBe(false);
  });

  it("reports cleanup failure with HTTP 500 and preserves legacy files when unlinking fails, then cleans up on retry", async () => {
    const dir = tempStateDir();
    const seeded = await seedLegacyPc(dir, "legacy-locked", "Locked PC");
    const manager = new MachineManager(dir, {} as PushService, {} as CompletionTracker, async () => { throw new Error("isolated local offline"); });
    cleanup.push(() => manager.stop());
    const keyDir = join(dir, "relay-pcs");
    const delReq = () => new Request(`http://127.0.0.1:7317/api/machines/legacy-relay/${seeded.id}`, {
      method: "DELETE",
      headers: { origin: "http://127.0.0.1:7317", "x-herdr-machine": "1", "x-herdr-update": "1" },
    });
    // Removing write permission on relay-pcs/ causes unlinkSync to throw EACCES (skipped if running as root).
    chmodSync(keyDir, 0o500);
    try {
      if (process.getuid?.() !== 0) {
        const failed = await handleMachineRequest(delReq(), manager, { owner: true, ownWindow: true });
        expect(failed.status).toBe(500);
        expect(await failed.json()).toMatchObject({ removed: false, remaining: 1, failed: true, error: { code: "delete_failed" } });
        expect(existsSync(join(keyDir, `${seeded.id}.json`))).toBe(true);
        expect(existsSync(join(dir, "relay-pcs.json"))).toBe(true);
      }
    } finally {
      chmodSync(keyDir, 0o700);
    }
    const retried = await handleMachineRequest(delReq(), manager, { owner: true, ownWindow: true });
    expect(retried.status).toBe(200);
    expect(await retried.json()).toEqual({ removed: true, remaining: 0 });
    expect(existsSync(join(dir, "relay-pcs.json"))).toBe(false);
  });

  it("distinguishes unreadable legacy files from absence via complete: false on GET /api/machines/legacy-relay", async () => {
    const dir = tempStateDir();
    const seeded = await seedLegacyPc(dir, "legacy-unreadable", "Unreadable PC");
    const manager = new MachineManager(dir, {} as PushService, {} as CompletionTracker, async () => { throw new Error("isolated local offline"); });
    cleanup.push(() => manager.stop());
    const keyPath = join(dir, "relay-pcs", `${seeded.id}.json`);
    const getReq = () => new Request("http://127.0.0.1:7317/api/machines/legacy-relay", {
      headers: { origin: "http://127.0.0.1:7317" },
    });

    expect(readLegacyRelayPcsSnapshot(dir)).toMatchObject({ pcs: [{ id: seeded.id }], complete: true });

    if (process.getuid?.() !== 0) {
      chmodSync(keyPath, 0o000);
      try {
        const res = await handleMachineRequest(getReq(), manager, { owner: true, ownWindow: true });
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ pcs: [], complete: false });
      } finally {
        chmodSync(keyPath, 0o600);
      }
    }

    const recovered = await handleMachineRequest(getReq(), manager, { owner: true, ownWindow: true });
    expect(recovered.status).toBe(200);
    expect(await recovered.json()).toMatchObject({ pcs: [{ id: seeded.id, server_id: seeded.serverId }], complete: true });

    expect(deleteLegacyRelayPc(dir, seeded.id)).toEqual({ removed: true, remaining: 0 });
    const empty = await handleMachineRequest(getReq(), manager, { owner: true, ownWindow: true });
    expect(empty.status).toBe(200);
    expect(await empty.json()).toEqual({ pcs: [], complete: true });
  });
});
