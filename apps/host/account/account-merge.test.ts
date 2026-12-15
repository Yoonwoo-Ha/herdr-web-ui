import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportAccountKey, signAccountRecord } from "../../../packages/crypto/account-records.ts";
import { mergeAccountState } from "./account-merge.ts";
import { relayIdentityPath } from "../relay/identity.ts";

/** Where an older release kept its removal evidence (legacy-state.ts reads it once). */
const REMOVAL_FILE = "account-removed.json";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function dir(): string {
  const made = mkdtempSync(join(tmpdir(), "ovis-account-merge-"));
  dirs.push(made);
  return made;
}
const put = (at: string, file: string, value: unknown) => writeFileSync(join(at, file), JSON.stringify(value), { mode: 0o600 });

describe("merging two folders' account state fails closed on what it cannot trust (T28, T48, S19)", () => {

  test("T41, T48: a waiting signed removal one folder counted is waiting in both after the merge", () => {
    const [active, sibling] = [dir(), dir()];
    const waiting = { v: 1, kind: "remove", id: "a".repeat(32), account: "acct_1", key: "k", signer: "s", issued_at: "2026-10-01T00:00:00.000Z", signature: "" };
    put(active, "account-pending.json", []);
    put(sibling, "account-pending.json", [waiting]);
    expect(mergeAccountState(active, sibling)).toBeNull();
    for (const at of [active, sibling]) expect(JSON.parse(readFileSync(join(at, "account-pending.json"), "utf8"))).toEqual([waiting]);
  });

  test("S19: a waiting list that is not one is refused, never merged as empty", () => {
    const [active, sibling] = [dir(), dir()];
    put(sibling, "account-pending.json", { not: "a list" });
    expect(mergeAccountState(active, sibling)).not.toBeNull();
  });

  test("S17-4, S19: two different waiting records under one id fail the merge closed", async () => {
    const [active, sibling] = [dir(), dir()];
    const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
    const key = await exportAccountKey(keys.publicKey);
    const pending = { v: 1, kind: "remove", id: "a".repeat(32), account: "acct_1", key, signer: key } as const;
    put(active, "account-pending.json", [await signAccountRecord({ ...pending, issued_at: "2026-10-01T00:00:00.000Z" }, keys.privateKey)]);
    put(sibling, "account-pending.json", [await signAccountRecord({ ...pending, issued_at: "2026-10-02T00:00:00.000Z" }, keys.privateKey)]);
    put(active, "account-held.json", { keys: [key], full: false });
    put(sibling, REMOVAL_FILE, { v: 1, markers: [], revokes: [], unrevokes: [] });
    const snapshot = () => [active, sibling].map((at) => readdirSync(at).sort().map((file) => [file, readFileSync(join(at, file), "utf8")]));
    const before = snapshot();

    expect(mergeAccountState(active, sibling)).toEqual(expect.stringContaining("conflicting records with the same id"));
    expect(snapshot()).toEqual(before);
  });

  test("#6454: a corrupt relay identity file in either folder fails account merge closed without writing", () => {
    const [active, sibling] = [dir(), dir()];
    const waiting = { v: 1, kind: "remove", id: "b".repeat(32), account: "acct_1", key: "k", signer: "s", issued_at: "2026-10-01T00:00:00.000Z", signature: "" };
    put(active, "account-pending.json", []);
    put(sibling, "account-pending.json", [waiting]);
    mkdirSync(join(sibling, "relay"), { mode: 0o700 });
    writeFileSync(relayIdentityPath(sibling), "{corrupt", { mode: 0o600 });

    expect(mergeAccountState(active, sibling)).toEqual(expect.stringContaining("identity.json"));
    expect(JSON.parse(readFileSync(join(active, "account-pending.json"), "utf8"))).toEqual([]);
    expect(JSON.parse(readFileSync(join(sibling, "account-pending.json"), "utf8"))).toEqual([waiting]);
  });

});
