/**
 * A timer pull skips the whole read (the snapshot and the listing check) while the account service's `snapshot_version`
 * stays the one the last committed read was made under, for at most SNAPSHOT_RECHECK_MS; any change, a missing version,
 * an error or the hour's end reads as before. The PC is bound by its own one press, so its listing check is the
 * completion call, as on PCs in use.
 */
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportAccountKey } from "../../shared/account-records.ts";
import { FakeAccountService } from "../../shared/account-service-fake.ts";
import { createServer } from "../index.ts";
import { rotateRelayIdentity } from "../relay/identity.ts";
import { TestClock } from "../relay/test-helpers.ts";
import { ACCOUNT, pressInto } from "./listed-pc.test-helpers.ts";
import { MAILBOX_PULL_MS, SNAPSHOT_RECHECK_MS } from "./mailbox.ts";

const closes: (() => void)[] = [];
afterEach(() => {
  setSystemTime();
  for (const close of closes.splice(0)) close();
});

const PULL = ["POST /v1/pc/challenge", "POST /v1/pc/mailbox"];
const WHOLE = [...PULL, "POST /v1/pc/challenge", "POST /v1/pc/snapshot", "POST /v1/pc/challenge", "POST /v1/pc/complete"];

async function boundPc(intercept?: (request: Request) => Response | undefined) {
  const stateDir = mkdtempSync(join(tmpdir(), "snapshot-skip-"));
  const service = new FakeAccountService();
  service.opensAll = true;
  rotateRelayIdentity(stateDir);
  const server = createServer({ port: 0, hostname: "127.0.0.1", token: "", tailscaleOwner: null, sidecar: false, stateDir, accountOpensAll: true,
    accountService: { url: "https://account.test", fetch: async (request: Request) => intercept?.(request) ?? service.fetch(request) } });
  closes.push(() => { server.stop(); rmSync(stateDir, { recursive: true, force: true }); });
  const { services } = server.context;
  await pressInto(service, services);
  const mailbox = services.accountMailbox;
  expect(await mailbox.readSnapshot()).toMatchObject({ committed: true });
  const pull = async () => {
    const from = service.requests.length;
    await mailbox.pull();
    expect(mailbox.error).toBeNull();
    return service.requests.slice(from);
  };
  return { service, services, mailbox, pull };
}

async function key(): Promise<string> {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  return await exportAccountKey(pair.publicKey);
}

describe("a pull skips the whole read while snapshot_version stays the same", () => {
  test("an unchanged version skips the snapshot and the listing check", async () => {
    const pc = await boundPc();
    expect(await pc.pull()).toEqual(WHOLE);
    expect(await pc.pull()).toEqual(PULL);
    expect(await pc.pull()).toEqual(PULL);
  });

  test("a changed version reads both, and the read commits what changed", async () => {
    const pc = await boundPc();
    await pc.pull();
    const laptop = await key();
    pc.service.registerDevice(ACCOUNT, laptop, "Laptop");
    expect(await pc.pull()).toEqual(WHOLE);
    expect(pc.services.accountRows?.store()?.rows().map((row) => row.key)).toContain(laptop);
    expect(await pc.pull()).toEqual(PULL);
    pc.service.removeDevice(ACCOUNT, laptop);
    expect(await pc.pull()).toEqual(WHOLE);
    expect(pc.services.accountRows?.store()?.rows().map((row) => row.key)).not.toContain(laptop);
  });

  test("a service that names no version is read in full on every pull, as before", async () => {
    const pc = await boundPc();
    pc.service.snapshotVersions = false;
    for (let index = 0; index < 3; index++) expect(await pc.pull()).toEqual(WHOLE);
  });

  test("after an hour on the wall clock or on the PC's own clock a pull reads anyway", async () => {
    const pc = await boundPc();
    const clock = new TestClock();
    pc.services.devices.useClock(clock);
    await pc.pull();
    clock.advance(SNAPSHOT_RECHECK_MS - 1);
    expect(await pc.pull()).toEqual(PULL);
    clock.advance(1);
    expect(await pc.pull()).toEqual(WHOLE);
    expect(await pc.pull()).toEqual(PULL);
    setSystemTime(new Date(Date.now() + SNAPSHOT_RECHECK_MS));
    expect(await pc.pull()).toEqual(WHOLE);
  });

  test("a whole read that failed is made again on the next pull, whatever the version says", async () => {
    let failSnapshot = false;
    const pc = await boundPc((request) => failSnapshot && new URL(request.url).pathname === "/v1/pc/snapshot" ? new Response(null, { status: 503 }) : undefined);
    await pc.pull();
    pc.service.registerDevice(ACCOUNT, await key(), "Laptop");
    failSnapshot = true;
    expect((await pc.pull()).slice(0, 3)).toEqual([...PULL, "POST /v1/pc/challenge"]);
    failSnapshot = false;
    expect(await pc.pull()).toEqual(WHOLE);
    expect(await pc.pull()).toEqual(PULL);
  });

  test("a pull whose mailbox read failed reads in full as before, and so does the next", async () => {
    let failMailbox = false;
    const pc = await boundPc((request) => failMailbox && new URL(request.url).pathname === "/v1/pc/mailbox" ? new Response(null, { status: 503 }) : undefined);
    await pc.pull();
    failMailbox = true;
    const from = pc.service.requests.length;
    await pc.mailbox.pull();
    expect(pc.mailbox.error).not.toBeNull();
    expect(pc.service.requests.slice(from)).toContain("POST /v1/pc/snapshot");
    failMailbox = false;
    expect(await pc.pull()).toEqual(WHOLE);
  });

  test("a change on the PC's side (a device revoked here) reads again under the same version", async () => {
    const pc = await boundPc();
    pc.service.registerDevice(ACCOUNT, await key(), "Laptop");
    await pc.pull();
    expect(await pc.pull()).toEqual(PULL);
    const row = pc.services.accountRows?.store()?.rows()[0];
    if (!row) throw new Error("the read admitted no account row");
    const gen = pc.services.devices.gen();
    pc.services.devices.revoke(row.id);
    expect(pc.services.devices.gen()).toBeGreaterThan(gen);
    expect(await pc.pull()).toEqual(WHOLE);
    expect(await pc.pull()).toEqual(PULL);
  });

  test("a PC its account removed notices on the next pull and leaves", async () => {
    const pc = await boundPc();
    await pc.pull();
    expect(await pc.pull()).toEqual(PULL);
    const identity = pc.services.relay.currentIdentity()!;
    const removed = await pc.service.fetch(new Request(`https://account.test/v1/pcs/${identity.server_id}`, { method: "DELETE",
      headers: { authorization: `Bearer ${pc.service.issueToken(ACCOUNT, { twoStep: true })}` } }));
    expect(removed.ok).toBe(true);
    const from = pc.service.requests.length;
    await pc.mailbox.pull();
    expect(pc.service.requests.slice(from)).toContain("POST /v1/pc/snapshot");
    expect(pc.services.devices.account()).toBeNull();
  });
});

test("an idle PC makes 28 account service requests an hour, where it made 72", async () => {
  const hour = async (versions: boolean) => {
    const pc = await boundPc();
    pc.service.snapshotVersions = versions;
    await pc.pull();
    const from = pc.service.requests.length;
    const start = Date.now();
    for (let pull = 1; pull * MAILBOX_PULL_MS <= SNAPSHOT_RECHECK_MS; pull++) {
      setSystemTime(new Date(start + pull * MAILBOX_PULL_MS));
      await pc.pull();
    }
    setSystemTime();
    return pc.service.requests.length - from;
  };
  expect(await hour(false)).toBe(72);
  expect(await hour(true)).toBe(28);
});
