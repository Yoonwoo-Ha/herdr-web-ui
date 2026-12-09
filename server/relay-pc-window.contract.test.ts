import { afterEach, expect, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WINDOW_SECRET_HEADER, type Machine, type MachineEvent } from "../shared/machines.ts";
import type { ServerMessage } from "../shared/protocol.ts";
import { MUX_SETUP_MS } from "../shared/relay-mux-engine.ts";
import { exportAccountKey } from "../shared/account-records.ts";
import { openRelayChannel, WINDOW_SIGN_MS } from "../shared/relay-channel.ts";
import * as channels from "../shared/relay-channel.ts";
import { MuxProtocolError } from "../shared/relay-mux.ts";
import { RelayPcKey } from "./relay-pc.ts";
import { sign, type RelayDevice } from "../shared/relay-device.ts";
import { createListedPc } from "./account/listed-pc.test-helpers.ts";
import { SIGN_IN_WAIT_MS } from "./account/mailbox.ts";
import { ask } from "./account/pairing.test-helpers.ts";
import { sessionSnapshot, workspaceClose, workspaceCreate } from "./herdr/client.ts";
import { DirectCarrier } from "./relay/direct.ts";
import { loadRelayIdentity } from "./relay/identity.ts";
import { relayClock } from "./relay/session.ts";
import { bounded, deferred, relayConnection, relayDevice, relayFixture, TestClock } from "./relay/test-helpers.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

/** The account helper builds the PC with relayAccountFixture and lists a separate sign-in key. */
async function listedTarget() {
  const clock = new TestClock();
  const epoch = Date.now();
  const time = spyOn(Date, "now").mockImplementation(() => epoch + clock.now());
  cleanup.push(() => time.mockRestore());
  const { fixture, device, member, serverId, service } = await createListedPc(close => cleanup.push(close), clock);
  const identity = loadRelayIdentity(fixture.stateDir);
  const direct = new DirectCarrier({
    identity, services: fixture.app.context.services, port: fixture.app.port,
    addresses: () => ["127.0.0.1"], preferredPort: 0, peerAllowed: () => true,
  });
  await direct.start();
  cleanup.push(() => direct.stop());
  const offer = { v: 1 as const, server_id: identity.server_id, server_public_key: identity.public_key, relay: "wss://relay.example.test" };
  const signingDevice: RelayDevice = { ...offer, device_id: device.id, private_key: device.keys.privateKey, public_spki: device.publicKey, label: "Laptop" };
  return { offer, signingDevice, device, member, serverId, service, fixture, clock, direct, dial: () => new WebSocket(`ws://127.0.0.1:${direct.port}/v1/ws?v=1`) };
}

test("relay AUTH delegated to the window admits a listed account key as a driving device", async () => {
  const target = await listedTarget();
  // The channel has no usable private key or paired id. The window is the only signer.
  let saved: RelayDevice = { ...target.signingDevice, device_id: null, private_key: target.device.keys.publicKey };
  const channel = await bounded(openRelayChannel(target.offer, {
    accountOpensAll: true, socket: target.dial,
    store: {
      get: async () => saved, update: async (_id, change) => (saved = change(saved)),
      list: async () => [saved], remove: async () => {},
    },
    signAuth: (nonce: Uint8Array, serverId: string) => sign(target.signingDevice, nonce, serverId),
  }));
  cleanup.push(() => channel.close());
  expect([channel.role, channel.device.device_id]).toEqual(["drive", target.device.id]);
});

const routes = "/api/machines/relay/account";
const SECRET = "window-secret-of-this-launch";
type SignLine = { ready: true; retained?: string[] } | { id: string; server_id: string; nonce: string };

async function sourceWindow(saved?: { id: string; openChannel?: typeof openRelayChannel; admitted?: true }) {
  const target = await listedTarget();
  const closed = deferred<void>();
  const stateDir = mkdtempSync(join(tmpdir(), "ovis-window-source-"));
  if (saved) {
    const key = await RelayPcKey.create(join(stateDir, "relay-pcs", `${saved.id}.json`), target.offer, () => true);
    const [device] = await key.list();
    const device_id = "1234567890abcdef";
    if (saved.admitted) target.fixture.app.context.services.devices.pairRelayApproved("Saved", device!.public_spki, { path: "code", id: device_id });
    await key.update(target.serverId, () => ({ ...device!, device_id }));
    writeFileSync(join(stateDir, "relay-pcs.json"), JSON.stringify([{ id: saved.id, enabled: true, name: "Saved", kind: "relay", relay: target.offer }]));
    const savedOpen = saved.openChannel;
    if (savedOpen) {
      const original = channels.openRelayChannel;
      const channel = spyOn(channels, "openRelayChannel").mockImplementation((offer, options) =>
        options.store instanceof RelayPcKey ? savedOpen(offer, options) : original(offer, options));
      cleanup.push(() => channel.mockRestore());
    }
  }
  const source = relayFixture(false, {
    stateDir, machines: true, accountService: { url: "off" }, windowSecret: SECRET,
    relayPcSocket: () => {
      const socket = target.dial();
      socket.addEventListener("close", () => closed.resolve());
      return socket;
    },
  });
  cleanup.push(() => source.close());
  const base = `http://127.0.0.1:${source.app.port}`;
  /** the desktop window by default; `own: false` is another program on this PC, on the same loopback address */
  const request = (path: string, method = "GET", body?: unknown, own = true) => fetch(`${base}${path}`, {
    method, headers: { origin: base, "content-type": "application/json", "x-herdr-machine": "1", "x-herdr-update": "1", ...(own ? { [WINDOW_SECRET_HEADER]: SECRET } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const openBody = { pc: { ...target.offer, name: "Account desk" }, public_key: target.device.publicKey };
  const open = (body: unknown = openBody) => request(`${routes}/open`, "POST", body);
  /** the window's sign stream, for its current sign-in key */
  const signs = async (publicKey: string = target.device.publicKey, retained: string[] = []) => {
    const response = await request(`${routes}/signs?public_key=${publicKey}`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/x-ndjson");
    if (!response.body) throw new Error("No sign stream");
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    cleanup.push(() => reader.cancel());
    let buffer = "";
    const next = async (): Promise<SignLine> => {
      for (;;) {
        const end = buffer.indexOf("\n");
        if (end !== -1) {
          const line: SignLine = JSON.parse(buffer.slice(0, end));
          buffer = buffer.slice(end + 1);
          return line;
        }
        const chunk = await bounded(reader.read());
        if (chunk.done) throw new Error("Sign stream ended");
        buffer += chunk.value;
      }
    };
    expect(await next()).toEqual(retained.length ? { ready: true, retained } : { ready: true });
    return { next, reader };
  };
  const challenge = async (stream: { next(): Promise<SignLine> }) => {
    const line = await stream.next();
    if (!("id" in line)) throw new Error("Expected a sign challenge");
    return line;
  };
  const answer = async (line: { id: string; server_id: string; nonce: string }, device: RelayDevice = target.signingDevice) =>
    request(`${routes}/sign`, "POST", { id: line.id, signature: await sign(device, Buffer.from(line.nonce, "base64url"), line.server_id) });
  /** opens the PC as the window does: holds the signs stream, asks, and signs the challenge */
  const opened = async () => {
    const stream = await signs();
    const response = open();
    expect((await answer(await challenge(stream))).status).toBe(204);
    const answered = await bounded(response);
    expect(answered.status).toBe(200);
    const { machine }: { machine: Machine } = await answered.json();
    return { stream, machine };
  };
  const roster = async (own = true) => (await (await request("/api/machines", "GET", undefined, own)).json() as { machines: Machine[] }).machines.map(row => row.id);
  return { target, source, base, request, openBody, open, signs, challenge, answer, opened, roster, closed };
}

async function savedRow(source: ReturnType<typeof relayFixture>, id: string, matches: (row: Machine) => boolean) {
  const found = deferred<Machine>();
  const stop = source.app.context.services.core.machines!.subscribe(event => {
    if (event.type !== "machines") return;
    const row = event.machines.find(row => row.id === id && matches(row));
    if (row) found.resolve(row);
  });
  try { return await bounded(found.promise); }
  finally { stop(); }
}

const attemptEnded = (row: Machine) => row.state === "error" || row.retry_in_ms !== undefined;

test("the desktop reads the target's links through its window tunnel, not the source's roster", async () => {
  const { opened, request, target } = await sourceWindow();
  const { machine } = await opened();
  const path = `/api/machines/${machine.id}/pc-links`;
  expect((await request(path, "GET", undefined, false)).status).toBe(403);
  const response = await request(path);
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ v: 1, browsers: [expect.objectContaining({ id: target.member.id })] });
});

test.each(["auth_failed", "auth_revoked", "held", "not_listed", "admission", "both keys refused", "timeout"] as const)(
  "desktop pairing fallback: saved pairing outcome %s controls retry and window key access", async (code) => {
    const id = crypto.randomUUID();
    const { source, target, request, signs, open, openBody, challenge, answer, roster } = await sourceWindow({
      id, ...(code === "auth_failed" || code === "both keys refused" ? {} : { openChannel: async () => { throw new MuxProtocolError(code, code); } }),
    });
    const saved = await savedRow(source, id, attemptEnded);
    if (code === "timeout") {
      expect(saved.state).toBe("reconnecting");
      expect(saved.pairing_refused).toBeUndefined();
      expect((await open({ ...openBody, refused_pairing: id })).status).toBe(409);
      return;
    }
    const retry = code === "held" || code === "not_listed" || code === "admission";
    expect(saved).toMatchObject({ state: retry ? "reconnecting" : "error", pairing_refused: true });
    expect(saved.retry_in_ms !== undefined).toBe(retry);
    expect((await open()).status).toBe(409); // old window
    if (code === "both keys refused") {
      target.service.removeDevice("acct_1", target.device.publicKey);
      expect(await target.fixture.app.context.services.accountMailbox.readSnapshot()).toMatchObject({ committed: true });
    }
    // the window key's refused sign-in waits on the target's clock for a fresh account read (mailbox.ts): run that wait out once it began
    const waiting = deferred<void>();
    if (code === "both keys refused") {
      const mailbox = target.fixture.app.context.services.accountMailbox;
      const pullForRefusedSignIn = mailbox.pullForRefusedSignIn.bind(mailbox);
      const refusedWait = spyOn(mailbox, "pullForRefusedSignIn").mockImplementation((deviceId, waitMs) => {
        const pulled = pullForRefusedSignIn(deviceId, waitMs);
        if (deviceId === target.device.id) waiting.resolve();
        return pulled;
      });
      cleanup.push(() => refusedWait.mockRestore());
    }
    const stream = await signs();
    const opening = open({ ...openBody, refused_pairing: id });
    expect((await answer(await challenge(stream))).status).toBe(204);
    if (code === "both keys refused") {
      await bounded(waiting.promise);
      target.clock.advance(SIGN_IN_WAIT_MS);
    }
    const response = await bounded(opening);
    if (code === "both keys refused") {
      expect(response.ok).toBe(false);
      const rows = (await (await request("/api/machines")).json()).machines as Machine[];
      expect(rows.filter(pc => pc.relay?.server_id === target.serverId)).toMatchObject([{ id, state: "error", error: saved.error }]);
      return;
    }
    expect(response.status).toBe(200);
    const { machine } = await response.json() as { machine: Machine };
    expect(machine).toMatchObject({ own_window_drives: true, state: "connected" });
    expect(await roster()).toContain(machine.id);
    expect(await roster()).not.toContain(id);
    expect(await roster(false)).toContain(id);
    expect(await roster(false)).not.toContain(machine.id);
    await request(`${routes}/close`, "POST", { server_id: openBody.pc.server_id });
    expect((await (await request("/api/machines")).json()).machines).toContainEqual(expect.objectContaining({ id, error: saved.error }));
  },
);

test("a saved pairing's refusal ends when a later try fails for good for another reason", async () => {
  const id = crypto.randomUUID();
  let attempt = 0;
  const { source } = await sourceWindow({
    id, openChannel: async () => {
      throw ++attempt === 1 ? new MuxProtocolError("held", "held") : new MuxProtocolError("unsupported_version", "unsupported_version");
    },
  });
  expect(await savedRow(source, id, attemptEnded)).toMatchObject({ state: "reconnecting", pairing_refused: true });
  const ended = await savedRow(source, id, row => row.state === "error");
  expect(ended.error).toBe("That PC runs a version of Ovis this app cannot talk to. Update both PCs.");
  expect(ended.pairing_refused).toBeUndefined();
});

test("desktop pairing fallback: a failed retry keeps the window PC until the saved pairing reconnects", async () => {
  const id = crypto.randomUUID();
  const original = channels.openRelayChannel;
  const lost = deferred<(error: Error) => void>();
  const retryStarted = deferred<void>(), failRetry = deferred<void>();
  let attempt = 0;
  const { source, signs, challenge, answer, open, openBody, roster } = await sourceWindow({
    id, admitted: true, openChannel: async (offer, options) => {
      if (++attempt === 1 && options.onClose) lost.resolve(options.onClose);
      if (attempt === 2) {
        retryStarted.resolve();
        await bounded(failRetry.promise);
        throw new MuxProtocolError("timeout", "timeout");
      }
      return original(offer, options);
    },
  });
  await savedRow(source, id, row => row.state === "connected");
  (await bounded(lost.promise))(new MuxProtocolError("held", "held"));
  const refused = await savedRow(source, id, attemptEnded);
  expect(refused).toMatchObject({ state: "reconnecting", pairing_refused: true });
  const stream = await signs();
  const opening = open({ ...openBody, refused_pairing: id });
  expect((await answer(await challenge(stream))).status).toBe(204);
  const response = await bounded(opening);
  expect(response.status).toBe(200);
  const { machine }: { machine: Machine } = await response.json();
  expect(machine.state).toBe("connected");
  expect(machine.pairing_refused).toBeUndefined();

  await bounded(retryStarted.promise);
  const failed = savedRow(source, id, attemptEnded);
  failRetry.resolve();
  expect(await failed).toMatchObject({ state: "reconnecting", pairing_refused: true });
  expect(await roster()).toContain(machine.id);
  expect(await roster()).not.toContain(id);

  expect((await savedRow(source, id, row => row.state === "connected")).pairing_refused).toBeUndefined();
  const rows = await roster();
  expect(rows).toContain(id);
  expect(rows).not.toContain(machine.id);
});

test("desktop pairing fallback: the saved pairing opens without a window, a sign stream or an account read", async () => {
  const id = crypto.randomUUID();
  const { source, open, openBody } = await sourceWindow({ id, admitted: true });
  expect((await savedRow(source, id, row => row.state === "connected")).error).toBeNull();
  expect((await open({ ...openBody, refused_pairing: id })).status).toBe(409);
});

/** relayClock timers of `ms` run on a test clock; every other one as it would */
function heldTimers(...held: number[]) {
  const clock = new TestClock();
  const scheduled = deferred<void>();
  const originalTimer = relayClock.setTimeout;
  const timer = spyOn(relayClock, "setTimeout").mockImplementation((callback, ms) => {
    if (!held.includes(ms)) return originalTimer(callback, ms);
    scheduled.resolve();
    return clock.setTimeout(callback, ms);
  });
  cleanup.push(() => timer.mockRestore());
  return { clock, scheduled: scheduled.promise };
}

test("only the own window may open and drive a temporary PC; closing the sign stream removes it, and it reopens under the same id", async () => {
  const { target, source, request, openBody, open, signs, answer, challenge, roster, closed } = await sourceWindow();
  const phone = await relayConnection(source);
  await phone.auth(await relayDevice(source));
  const remoteOpen = await ask(phone, `${routes}/open`, { method: "POST", body: openBody });
  expect([remoteOpen.status, remoteOpen.body.error?.code]).toEqual([403, "own_window_only"]);
  for (const path of ["signs", "sign"] as const) {
    const refused = await ask(phone, `${routes}/${path}`, path === "sign" ? { method: "POST", body: {} } : {});
    expect([refused.status, refused.body.error?.code]).toEqual([403, "own_window_only"]);
  }
  // another program on this PC reaches the same loopback address, without the window's secret
  for (const [path, method, body] of [["open", "POST", openBody], ["signs", "GET", undefined], ["sign", "POST", {}]] as const) {
    const refused = await request(`${routes}/${path}`, method, body, false);
    expect([refused.status, (await refused.json()).error?.code]).toEqual([403, "own_window_only"]);
  }

  const first = await signs();
  const firstOpen = open();
  const line = await challenge(first);
  expect(line.server_id).toBe(target.offer.server_id);
  const second = await signs();
  expect(await second.next()).toEqual(line);
  expect(await bounded(first.reader.read())).toMatchObject({ done: true });
  const concurrent = open();
  expect((await answer(line)).status).toBe(204);
  const spent = await answer(line);
  expect(spent.status).toBe(404);
  expect(await spent.json()).toMatchObject({ error: { code: "unknown_challenge" } });
  const response = await bounded(firstOpen);
  expect(response.status).toBe(200);
  const { machine }: { machine: Machine } = await response.json();
  expect(machine).toMatchObject({ id: `account-${target.offer.server_id}`, kind: "relay", state: "connected", relay: { server_id: target.offer.server_id }, own_window_drives: true, view_only: true });
  for (const duplicate of [await bounded(concurrent), await open()]) {
    expect(duplicate.status).toBe(200);
    expect(await duplicate.json()).toMatchObject({ machine: { id: machine.id } });
  }

  const { workspace } = await workspaceCreate({ cwd: source.stateDir, label: "Window relay before" });
  try {
    const route = `/api/machines/${machine.id}/workspace/rename`;
    const rename = { workspace_id: workspace.workspace_id, label: "Window relay after" };
    const label = async () => (await sessionSnapshot()).workspaces.find(row => row.workspace_id === workspace.workspace_id)?.label;
    // another device, or another program on this PC, neither drives nor reads the window's PC
    const refused = await ask(phone, route, { method: "POST", body: rename });
    expect([refused.status, refused.body.error?.code]).toEqual([403, "own_window_only"]);
    const loopback = await request(route, "POST", rename, false);
    expect([loopback.status, (await loopback.json()).error?.code]).toEqual([403, "own_window_only"]);
    const read = `/api/machines/${machine.id}/session`;
    const phoneRead = await ask(phone, read);
    expect([phoneRead.status, phoneRead.body.error?.code]).toEqual([403, "own_window_only"]);
    const loopbackRead = await request(read, "GET", undefined, false);
    expect([loopbackRead.status, (await loopbackRead.json()).error?.code]).toEqual([403, "own_window_only"]);
    expect((await request(read)).status).toBe(200);
    expect(await label()).toBe("Window relay before");
    expect((await request(route, "POST", rename)).status).toBe(200);
    expect(await label()).toBe("Window relay after");
  } finally { await workspaceClose(workspace.workspace_id); }

  // An ordinary save while the row exists must still leave no registration or key on disk.
  expect((await request(`/api/machines/${machine.id}`, "PATCH", { name: "Temporary" })).status).toBe(200);
  expect(existsSync(join(source.stateDir, "relay-pcs.json"))).toBe(false);
  expect(existsSync(join(source.stateDir, "relay-pcs", `${machine.id}.json`))).toBe(false);

  const gone = spyOn(source.app.context.services.core.push, "gone");
  cleanup.push(() => gone.mockRestore());
  const grace = heldTimers(15_000);
  await second.reader.cancel();
  await bounded(grace.scheduled);
  grace.clock.advance(14_999);
  expect(await roster()).toContain(machine.id);
  grace.clock.advance(1);
  await bounded(closed.promise);
  expect(await roster()).not.toContain(machine.id);
  // its alerts' state went with it
  expect(gone.mock.calls.some(([panes, , id]) => id === machine.id && panes.length === 0)).toBe(true);

  // the window comes back: the same PC keeps its id (fold state, links)
  const again = await signs();
  const reopening = open();
  expect((await answer(await challenge(again))).status).toBe(204);
  const reopened = await bounded(reopening);
  expect(reopened.status).toBe(200);
  expect(await reopened.json()).toMatchObject({ machine: { id: machine.id, state: "connected" } });
});

test("a reloaded window receives its retained tunnel before grace expires and keeps its tree past expiry", async () => {
  const { opened, target, signs, roster } = await sourceWindow();
  const { stream, machine } = await opened();
  const grace = heldTimers(15_000);
  await stream.reader.cancel();
  await bounded(grace.scheduled);
  grace.clock.advance(14_999);
  await signs(target.device.publicKey, [target.serverId]);
  grace.clock.advance(1);
  expect(await roster()).toContain(machine.id);
});

test("a paired device and another local program are never told of the window's PCs; the own window is", async () => {
  const { source, base, opened, roster } = await sourceWindow();
  const { machine } = await opened();
  const phone = await relayConnection(source, { websocket: source.app.context.services.core.socketHandlers });
  await phone.auth(await relayDevice(source));
  const listed = await ask(phone, "/api/machines");
  expect(listed.status).toBe(200);
  const ids = (listed.body as unknown as { machines: Machine[] }).machines.map(row => row.id);
  expect(ids).toContain("local");
  expect(ids).not.toContain(machine.id);
  expect(await roster(false)).not.toContain(machine.id);
  expect(await roster()).toContain(machine.id);

  const rosterOf = (message: ServerMessage): string[] | null => message.type === "machine-event" && (message.event as MachineEvent).type === "machines"
    ? (message.event as Extract<MachineEvent, { type: "machines" }>).machines.map(row => row.id) : null;
  const socket = phone.openSocket("/ws");
  await socket.opened;
  socket.send({ type: "machine-events", enabled: true });
  const told = rosterOf(await socket.until(message => rosterOf(message) !== null));
  expect(told).toContain("local");
  expect(told).not.toContain(machine.id);

  const own = new WebSocket(`ws://127.0.0.1:${source.app.port}/ws`, { headers: { origin: base, [WINDOW_SECRET_HEADER]: SECRET } } as unknown as string[]);
  cleanup.push(() => own.close());
  const ownRoster = deferred<string[]>();
  own.addEventListener("message", (event) => {
    const ids = rosterOf(JSON.parse(String(event.data)) as ServerMessage);
    if (ids !== null) ownRoster.resolve(ids);
  });
  await bounded(new Promise(resolve => own.addEventListener("open", resolve, { once: true })));
  own.send(JSON.stringify({ type: "machine-events", enabled: true }));
  expect(await bounded(ownRoster.promise)).toContain(machine.id);
});

test("an open with another sign-in key closes what the previous key opened, and a challenge takes only its own key's signature", async () => {
  const { open, openBody, challenge, answer, opened, roster, closed, target } = await sourceWindow();
  const { stream, machine } = await opened();
  const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const other: RelayDevice = { ...target.signingDevice, private_key: keys.privateKey, public_spki: await exportAccountKey(keys.publicKey) };
  const expiry = heldTimers(WINDOW_SIGN_MS);
  const replacing = open({ ...openBody, public_key: other.public_spki });
  const line = await challenge(stream);
  await bounded(closed.promise);
  expect(await roster()).not.toContain(machine.id);
  // signed by the previous sign-in's key: not an answer, and the challenge still waits for the new key
  expect((await answer(line)).status).toBe(404);
  expiry.clock.advance(WINDOW_SIGN_MS);
  const response = await bounded(replacing);
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ machine: { state: "reconnecting" } });
});

test("a sign stream for another sign-in key closes what the previous key opened, though that key opens nothing", async () => {
  const { signs, opened, roster, closed } = await sourceWindow();
  const { machine } = await opened();
  const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  await signs(await exportAccountKey(keys.publicKey));
  await bounded(closed.promise);
  expect(await roster()).not.toContain(machine.id);
});

test("a window challenge ends before the PC's own setup deadline: a later answer is refused and the machine reconnects", async () => {
  const { open, signs, challenge, answer } = await sourceWindow();
  const stream = await signs();
  // the PC's setup deadline (MUX_SETUP_MS) and the window's run on one test clock from here on
  const clock = new TestClock();
  const realTimer = relayClock.setTimeout;
  const timer = spyOn(relayClock, "setTimeout").mockImplementation((callback, ms) => ms <= MUX_SETUP_MS * 2 ? clock.setTimeout(callback, ms) : realTimer(callback, ms));
  cleanup.push(() => timer.mockRestore());
  const opening = open();
  const line = await challenge(stream);
  clock.advance(MUX_SETUP_MS);
  const late = await answer(line);
  expect(late.status).toBe(404);
  expect(await late.json()).toMatchObject({ error: { code: "unknown_challenge" } });
  const response = await bounded(opening);
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ machine: { state: "reconnecting", own_window_drives: true } });
});

test("a PC that admits the window's key only to watch is not driven by the window either", async () => {
  const { target, opened } = await sourceWindow();
  const { devices } = target.fixture.app.context.services;
  target.service.removeDevice("acct_1", target.device.publicKey);
  expect(await target.fixture.app.context.services.accountMailbox.readSnapshot()).toMatchObject({ committed: true });
  const row = devices.pairRelayApproved("Window", target.device.publicKey, { path: "code", id: target.device.id });
  expect(row?.device.id).toBe(target.device.id);
  expect(devices.update(target.device.id, { role: "watch" })).toMatchObject({ role: "watch" });
  const { machine } = await opened();
  expect(machine).toMatchObject({ state: "connected", view_only: true });
  expect(machine.own_window_drives).toBeUndefined();
});

test("only the own window may close a temporary PC; closing an open one drops it from the roster and repeats are idempotent", async () => {
  const { target, source, base, request, opened, roster, closed } = await sourceWindow();
  const phone = await relayConnection(source);
  await phone.auth(await relayDevice(source));
  const closeBody = { server_id: target.offer.server_id };
  const remoteClose = await ask(phone, `${routes}/close`, { method: "POST", body: closeBody });
  expect([remoteClose.status, remoteClose.body.error?.code]).toEqual([403, "own_window_only"]);
  const loopbackClose = await request(`${routes}/close`, "POST", closeBody, false);
  expect([loopbackClose.status, (await loopbackClose.json()).error?.code]).toEqual([403, "own_window_only"]);

  const wrongMethod = await request(`${routes}/close`, "GET");
  expect([wrongMethod.status, (await wrongMethod.json()).error?.code]).toEqual([405, "method_not_allowed"]);
  for (const invalid of [{}, { server_id: "" }, { server_id: "not-hex" }, { server_id: "A".repeat(32) }, { server_id: 123 }]) {
    const rejected = await request(`${routes}/close`, "POST", invalid);
    expect([rejected.status, (await rejected.json()).error?.code]).toEqual([400, "invalid_body"]);
  }

  const { machine } = await opened();
  expect(await roster()).toContain(machine.id);

  const rosterOf = (message: ServerMessage): string[] | null => message.type === "machine-event" && (message.event as MachineEvent).type === "machines"
    ? (message.event as Extract<MachineEvent, { type: "machines" }>).machines.map(row => row.id) : null;
  const own = new WebSocket(`ws://127.0.0.1:${source.app.port}/ws`, { headers: { origin: base, [WINDOW_SECRET_HEADER]: SECRET } } as unknown as string[]);
  cleanup.push(() => own.close());
  const initialRoster = deferred<string[]>();
  const droppedRoster = deferred<string[]>();
  let sawMachine = false;
  own.addEventListener("message", (event) => {
    const ids = rosterOf(JSON.parse(String(event.data)) as ServerMessage);
    if (ids === null) return;
    if (!sawMachine && ids.includes(machine.id)) { sawMachine = true; initialRoster.resolve(ids); }
    else if (sawMachine && !ids.includes(machine.id)) droppedRoster.resolve(ids);
  });
  await bounded(new Promise(resolve => own.addEventListener("open", resolve, { once: true })));
  own.send(JSON.stringify({ type: "machine-events", enabled: true }));
  expect(await bounded(initialRoster.promise)).toContain(machine.id);

  const gone = spyOn(source.app.context.services.core.push, "gone");
  cleanup.push(() => gone.mockRestore());

  const closing = await request(`${routes}/close`, "POST", closeBody);
  expect(closing.status).toBe(200);
  expect(await closing.json()).toEqual({ ok: true });
  await bounded(closed.promise);
  expect(await bounded(droppedRoster.promise)).not.toContain(machine.id);
  expect(await roster()).not.toContain(machine.id);
  expect(gone.mock.calls.some(([panes, , id]) => id === machine.id && panes.length === 0)).toBe(true);

  // already gone (and an unknown valid server_id): idempotent 200
  for (const serverId of [target.offer.server_id, "0".repeat(32)]) {
    const again = await request(`${routes}/close`, "POST", { server_id: serverId });
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ ok: true });
  }
});

test("closing a temporary PC while its open is in flight aborts the open and its pending challenge", async () => {
  const { target, request, open, signs, challenge, answer, roster, closed } = await sourceWindow();
  const stream = await signs();
  const opening = open();
  const line = await challenge(stream);
  expect(line.server_id).toBe(target.offer.server_id);

  const closing = await request(`${routes}/close`, "POST", { server_id: target.offer.server_id });
  expect(closing.status).toBe(200);
  expect(await closing.json()).toEqual({ ok: true });

  const openResponse = await bounded(opening);
  expect([openResponse.status, (await openResponse.json()).error?.code]).toEqual([502, "machine_unavailable"]);
  await bounded(closed.promise);
  const late = await answer(line);
  expect([late.status, (await late.json()).error?.code]).toEqual([404, "unknown_challenge"]);
  expect(await roster()).not.toContain(`account-${target.offer.server_id}`);

  // the same PC can still open again afterwards
  const reopening = open();
  expect((await answer(await challenge(stream))).status).toBe(204);
  const reopened = await bounded(reopening);
  expect(reopened.status).toBe(200);
  expect(await reopened.json()).toMatchObject({ machine: { id: `account-${target.offer.server_id}`, state: "connected" } });
});
