import { afterEach, beforeEach, describe, expect, it, jest } from "bun:test";
import type { OtherPcCandidate, OtherPcTransport } from "./lib/relay/otherPc.ts";
import { RelayPcOfflineError, RelayRefusedError, RelayUnreachableError } from "./lib/relay/channel.ts";
import { CarrierDownError } from "./lib/transport.ts";
import { reloadPage } from "./lib/relay/fits.ts";
import { loadedAnew, PhonePc, PhonePcs } from "./pcs.ts";
import { Shown } from "./shown.ts";
import { holdBack, LateSocket } from "./socket.ts";

/** A PC over a transport whose connection the test takes away and gives back. */
function reached(answer: (target: string) => Response, version = "0.6.0") {
  let looks: (() => void)[] = [], tolds = 0;
  const asked: string[] = [], waiters: { count: number; resolve: () => void }[] = [];
  const notify = (): void => { for (const waiter of waiters.splice(0)) if (looks.length >= waiter.count) waiter.resolve(); else waiters.push(waiter); };
  const transport = {
    route: "relay" as "relay" | undefined, server: { version, relayProtocol: 1 } as { version: string; relayProtocol: number; minSupportedClient?: string },
    onRouteChange: (look: () => void) => { looks.push(look); notify(); return () => { looks = looks.filter((one) => one !== look); }; },
    fetch: async (target: string) => { if (!transport.route) throw new CarrierDownError(); asked.push(target); return answer(target); },
    openSocket: (target: string) => { asked.push(target); return Object.assign(new EventTarget(), { send: () => {} }); },
    close: () => {},
  };
  const pc = new PhonePc({ server_id: "a".repeat(32) } as OtherPcCandidate, () => { tolds += 1; }, () => async () => transport as unknown as OtherPcTransport);
  const waitFor = (count: number): Promise<void> => looks.length >= count ? Promise.resolve() : new Promise((resolve) => waiters.push({ count, resolve }));
  return { pc, asked, updates: (server: typeof transport.server) => { transport.server = server; }, waits: () => looks.length, waitFor, told: () => tolds, route: (route: "relay" | undefined) => { transport.route = route; for (const look of looks) look(); } };
}
const stream = (): Response => new Response("data: {}\n\n", { headers: { "content-type": "text/event-stream" } });
const online = async (pc: PhonePc): Promise<void> => {
  const deadline = Date.now() + 2_000;
  while ((await pc.fetch("/v1/events")).status !== 200) {
    if (Date.now() > deadline) throw new Error("the PC did not come online");
    await Bun.sleep(25);
  }
};

it("checks even a carrier that still looks open, and retries a disconnected one", async () => {
  const calls: string[] = [];
  const transport = { route: "relay" as "relay" | undefined, close() {}, probeCarrier() { calls.push("probe"); }, reconnectNow() { calls.push("retry"); } };
  const pc = new PhonePc({ server_id: "a".repeat(32) } as OtherPcCandidate, () => {}, () => async () => transport as unknown as OtherPcTransport);
  await pc.connected();
  pc.again();
  transport.route = undefined;
  pc.again();
  expect(calls).toEqual(["probe", "retry"]);
  pc.close();
});

it("lets what only listens wait for the connection, and says of all else at once that the PC has not heard of it", async () => {
  const { pc, asked, route } = reached(stream);
  await pc.connected();
  route(undefined);
  const events = pc.fetch("/v1/events");
  expect((await pc.fetch("/v1/panes/p1/message", { method: "POST" })).status).toBe(503);
  expect(asked).toEqual([]);
  route("relay");
  expect((await events).status).toBe(200);
  expect(asked).toEqual(["/v1/events"]);
});

it("opens a socket once the connection is back, and closes one to a PC that is off", async () => {
  const { pc, asked, waitFor, route } = reached(stream), later = (open: Promise<WebSocket>): Promise<string> => new Promise((resolve) => { const socket = new LateSocket(() => open); socket.onopen = () => { resolve("open"); }; socket.onclose = () => { resolve("closed"); }; });
  await pc.connected();
  route(undefined);
  const opened = pc.openSocket("/v1/panes/p1/terminal"), told = later(opened);
  await waitFor(1);
  expect(asked).toEqual([]);
  route("relay");
  (await opened).dispatchEvent(new Event("open"));
  expect(await told).toBe("open");
  expect(await later(new PhonePc({ server_id: "a".repeat(32) } as OtherPcCandidate, () => {}, () => async () => { throw new CarrierDownError(); }).openSocket("/v1/panes/p1/terminal"))).toBe("closed");
});

it("shares one open even with a reader called back by the relay, and ignores a past open after a restart", async () => {
  const attempts: { fail: (error: Error) => void; away: (yes: boolean) => void }[] = [];
  const again = Promise.withResolvers<OtherPcTransport>();
  const transport = { route: "relay", server: { version: "0.6.0", relayProtocol: 1 }, fetch: async () => stream(), close() {} } as unknown as OtherPcTransport;
  let looking: Promise<OtherPcTransport | null> | undefined;
  const pc = new PhonePc({ server_id: "a".repeat(32) } as OtherPcCandidate, () => {}, (away) => async (_, __, fail) => {
    attempts.push({ fail, away });
    if (attempts.length === 1) {
      away(true);
      return await again.promise;
    }
    return transport;
  }, () => { if (attempts.length === 1 && !looking) looking = pc.connected(); });
  expect((await pc.fetch("/v1/events")).status).toBe(503);
  expect(await looking).toBeNull();
  expect(attempts.length).toBe(1);
  const reopened = pc.connected();
  again.resolve(transport);
  await reopened;
  attempts[0]!.fail(new RelayPcOfflineError());
  pc.again();
  await Promise.all([pc.connected(), pc.connected()]);
  attempts[0]!.away(true);
  attempts[0]!.fail(new RelayUnreachableError(1006));
  expect(pc.cause).toBeUndefined();
  expect((await pc.fetch("/v1/events")).status).toBe(200);
  expect(attempts.length).toBe(2);
  pc.close();
});

it("says at once that the PC is off once the relay says so, and answers when it has come", async () => {
  const transport = Promise.withResolvers<OtherPcTransport>();
  let opens = 0;
  const pc = new PhonePc({ server_id: "a".repeat(32) } as OtherPcCandidate, () => {}, (away) => async () => {
    opens += 1;
    if (opens === 1) { away(true); return await transport.promise; }
    away(false);
    return await transport.promise;
  });
  expect((await pc.fetch("/v1/events")).status).toBe(503);
  transport.resolve({ route: "relay", server: { version: "0.6.0", relayProtocol: 1 }, fetch: async () => stream() } as unknown as OtherPcTransport);
  pc.again();
  await online(pc);
});

it("knows an Ovis from before the new screens, by its version or by the page it answers with", async () => {
  const page = (): Response => new Response("<!doctype html>", { headers: { "content-type": "text/html" } });
  const old = reached(stream, "0.5.18"), last = reached(page, "0.5.19");
  expect((await old.pc.fetch("/v1/panes/p1/chat")).status).toBe(409);
  // the oldest would end the connection over what the new screens send: it is only asked what it offers to update to
  expect(old.asked).toEqual(["/api/updates"]);
  expect((await last.pc.fetch("/v1/events?others")).status).toBe(409);
  expect([old.told(), last.told()]).toEqual([1, 1]);
});

it("has an old Ovis updated as somebody comes to it, says so while it runs, and is seen once it is back", async () => {
  const offer = { managed: true, phase: "idle", current_version: "0.5.17", latest_version: "0.6.0", latest_revision: "f".repeat(40), available: true, checked_at: null, blocked_reason: null, error: null, revision_bound_install: true };
  const far = reached((target) => target === "/api/updates" ? Response.json(offer) : target === "/api/updates/install" ? Response.json({ accepted: true }, { status: 202 }) : stream(), "0.5.17");
  // the first word that it is too old, with which the page may leave, comes after the update was asked for
  expect((await far.pc.fetch("/v1/events")).status).toBe(409);
  expect([far.asked, far.pc.update, far.told()]).toEqual([["/api/updates", "/api/updates/install"], "runs", 1]);
  await far.pc.fetch("/v1/events");
  expect(far.asked.filter((target) => target.endsWith("install")).length).toBe(1);
  const back = reached(stream, "0.6.0");
  expect([(await back.pc.fetch("/v1/events")).status, back.asked, back.pc.update]).toEqual([200, ["/v1/events"], undefined]);
  far.pc.close();
});

it("has no PC updated from a device that may only watch it", async () => {
  const asked: string[] = [], transport = { route: "relay", role: "watch", server: { version: "0.5.17", relayProtocol: 1 }, fetch: async (target: string) => { asked.push(target); return stream(); }, close: () => {} };
  const pc = new PhonePc({ server_id: "a".repeat(32) } as OtherPcCandidate, () => {}, () => async () => transport as unknown as OtherPcTransport);
  expect([(await pc.fetch("/v1/events")).status, await pc.renew(), asked]).toEqual([409, false, []]);
});

it("tells who waits for the connection once there will be none, and opens nothing after it was closed", async () => {
  const { pc, asked, waitFor, route } = reached(stream);
  await pc.connected();
  route(undefined);
  const events = pc.fetch("/v1/events"), socket = pc.openSocket("/v1/panes/p1/terminal").then(() => "open", () => "none");
  await waitFor(2);
  pc.close();
  expect([(await events).status, await socket]).toEqual([503, "none"]);
  expect((await pc.fetch("/v1/events")).status).toBe(503);
  expect(asked).toEqual([]);
});

it("stays closed once it was, whatever becomes of the socket behind it", async () => {
  const sent: unknown[] = [], there = Object.assign(new EventTarget(), { readyState: 1, send: (data: unknown) => { sent.push(data); }, close: () => {} });
  const socket = new LateSocket(async () => there as unknown as WebSocket), heard: string[] = [];
  for (const type of ["open", "message", "close"]) socket.addEventListener(type, () => { heard.push(type); });
  await Promise.resolve();
  there.dispatchEvent(new Event("open"));
  socket.send("a");
  there.dispatchEvent(new CloseEvent("close"));
  // the connection goes on where it was
  there.dispatchEvent(new MessageEvent("message", { data: "late" }));
  there.dispatchEvent(new CloseEvent("close"));
  socket.send("b");
  expect([heard, sent, socket.readyState]).toEqual([["open", "close"], ["a"], WebSocket.CLOSED]);
});

it("says why the PC is not reached as far as that is known, and tries it at once for who asks", async () => {
  let fails: Error | null = new RelayUnreachableError(1006), opens = 0, asked = 0, looks: (() => void)[] = [];
  const causes: unknown[] = [], transport = { route: "relay" as "relay" | undefined, unreached: undefined as "pc" | "relay" | "places" | undefined, server: { version: "0.6.0", relayProtocol: 1 }, onRouteChange: (look: () => void) => { looks.push(look); return () => { looks = looks.filter((one) => one !== look); }; }, reconnectNow: () => { asked += 1; }, fetch: async () => stream(), close: () => {} };
  const pc: PhonePc = new PhonePc({ server_id: "a".repeat(32) } as OtherPcCandidate, () => {}, () => async () => { opens += 1; if (fails) throw fails; return transport as unknown as OtherPcTransport; }, () => { causes.push(pc.cause); });
  expect([(await pc.fetch("/v1/events")).status, pc.cause]).toEqual([503, "relay"]);
  // it is not tried anew before its time, but for who asks
  await pc.fetch("/v1/events");
  expect(opens).toBe(1);
  for (const [error, cause] of [[new RelayRefusedError(1013), "other"], [new RelayPcOfflineError(), "pc"], [new Error("no more is known"), undefined]] as const) {
    fails = error;
    pc.again();
    await pc.fetch("/v1/events");
    expect(pc.cause).toBe(cause);
  }
  expect(opens).toBe(4);
  fails = null;
  pc.again();
  expect([(await pc.fetch("/v1/events")).status, pc.cause]).toEqual([200, undefined]);
  // its connection goes, and one press is one try
  Object.assign(transport, { route: undefined, unreached: "places" });
  for (const look of looks) look();
  expect(causes).toEqual(["relay", "other", "pc", undefined, undefined, "places"]);
  pc.again();
  expect(asked).toBe(1);
});

it("keeps a visible page's retry at AGAIN_MS while its PC is offline", async () => {
  jest.useFakeTimers();
  try {
    let opens = 0;
    const pc = new PhonePc({ server_id: "a".repeat(32) } as OtherPcCandidate, () => {}, () => async () => {
      opens += 1;
      throw new RelayPcOfflineError();
    });
    const offline = async (): Promise<number> => (await pc.fetch("/v1/events")).status;
    expect([await offline(), opens]).toEqual([503, 1]);
    jest.advanceTimersByTime(1_499);
    expect([await offline(), opens]).toEqual([503, 1]);
    jest.advanceTimersByTime(1);
    expect([await offline(), opens]).toEqual([503, 2]);
    jest.advanceTimersByTime(1_500);
    expect([await offline(), opens]).toEqual([503, 3]);
    pc.close();
  } finally { jest.useRealTimers(); }
});

it("says that nobody is there for the PC as soon as the relay does, while it is still waited for", async () => {
  const pc = new PhonePc({ server_id: "a".repeat(32) } as OtherPcCandidate, () => {}, (away) => async () => { away(true); return await new Promise<never>(() => {}); });
  await pc.fetch("/v1/events");
  expect(pc.cause).toBe("pc");
});

it("says of a message given up before there was a connection that the PC has not heard of it", async () => {
  const over = new AbortController(), pc = new PhonePc({ server_id: "a".repeat(32) } as OtherPcCandidate, () => {}, () => () => new Promise(() => {}));
  const message = pc.fetch("/v1/panes/p1/message", { method: "POST", signal: over.signal }), read = pc.fetch("/v1/panes/p1/chat", { signal: over.signal }).then(() => "read", () => "given up");
  over.abort();
  expect([(await message).status, await read]).toEqual([503, "given up"]);
});

it("gives a press up that waits too long for the first connection, so that it does nothing later", async () => {
  jest.useFakeTimers();
  const pc = new PhonePc({ server_id: "a".repeat(32) } as OtherPcCandidate, () => {}, () => () => new Promise(() => {}));
  const stop = pc.fetch("/v1/panes/p1/stop", { method: "POST" });
  jest.advanceTimersByTime(6_000);
  expect((await stop).status).toBe(503);
});

it("is another PC under another sign-in or pairing, and the same one where the relay it came by was written down", async () => {
  const saved = { deviceId: "d1", publicSpki: "k1", serverPublicKey: "s", relay: "wss://one" }, browser = { account: "a", signInId: "i1", serverPublicKey: "s" };
  const candidate = (more: Partial<OtherPcCandidate>): OtherPcCandidate => ({ server_id: "a".repeat(32), name: null, relay: "wss://one", ...more });
  const open = (more: Partial<OtherPcCandidate>): PhonePc => new PhonePc(candidate(more), () => {}, () => async () => ({ route: "relay", close: () => {} }) as unknown as OtherPcTransport);
  const paired = open({ saved }), listed = open({ browser });
  expect(paired.isStill(candidate({ saved: { ...saved, relay: "wss://two" } }))).toBe(false);
  await Promise.all([paired.connected(), listed.connected()]);
  expect(paired.isStill(candidate({ saved: { ...saved, relay: "wss://two" } }))).toBe(true);
  expect(paired.isStill(candidate({ saved: { ...saved, deviceId: "d2" } }))).toBe(false);
  expect(listed.isStill(candidate({ browser, saved }))).toBe(true);
  expect(listed.isStill(candidate({ browser: { ...browser, signInId: "i2" } }))).toBe(false);
});

it("lets a connection go on after a gap only where the PC has said to have typed all of it, also once the terminal was closed", () => {
  let check = (): boolean => true, look = (): void => {}, stopped = 0;
  const transport = { route: "relay" as "relay" | undefined, onResumeCheck: (now: () => boolean) => { check = now; return () => { stopped += 1; }; }, onRouteChange: (now: () => void) => { look = now; return () => { stopped += 1; }; } };
  let closed = 0;
  const socket = Object.assign(new EventTarget(), { send: () => {}, close: () => {} }) as unknown as WebSocket, says = (word: object): void => { socket.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(word) })); };
  const route = (now: "relay" | undefined): void => { transport.route = now; look(); };
  socket.addEventListener("close", () => { closed += 1; });
  holdBack(transport, socket);
  says({ type: "here", typed: 7 });
  socket.send(new Uint8Array(2));
  socket.send(JSON.stringify({ type: "there" }));
  expect(check()).toBe(false);
  says({ type: "typed", bytes: 9 });
  expect(check()).toBe(true);
  socket.send(new Uint8Array(1));
  // what is typed from now on goes nowhere, so the terminal hears of it at once, and once
  route(undefined);
  route(undefined);
  expect([closed, check(), stopped]).toEqual([1, false, 0]);
  route("relay");
  expect([closed, stopped]).toEqual([1, 2]);
});

const ME = "a".repeat(32), OTHER = "b".repeat(32), had = new Map(["window", "document", "localStorage", "navigator"].map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
beforeEach(() => {
  const kept = new Map<string, string>(), stand = (name: string, value: unknown): void => { Object.defineProperty(globalThis, name, { value, configurable: true, writable: true }); };
  stand("window", new EventTarget());
  stand("document", Object.assign(new EventTarget(), { hidden: false }));
  stand("localStorage", { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); }, removeItem: (key: string) => { kept.delete(key); } });
});
afterEach(() => { jest.useRealTimers(); for (const [name, was] of had) { if (was) Object.defineProperty(globalThis, name, was); else Reflect.deleteProperty(globalThis, name); } });

it("finds a PC that only the account knows once that was asked, and lets go of it as soon as somebody signs out", async () => {
  // what it looks after by the clock is another matter, and would go on after this
  jest.useFakeTimers();
  let session: { account: string; sign_in_id: string } | undefined = { account: "me", sign_in_id: "i1" }, asked = 0;
  const join = { relay: "wss://relay.test", server_public_key: "k" };
  const told: string[] = [], shown = new Shown(ME), pcs = new PhonePcs(shown, (id) => { told.push(id); }, {
    devices: { list: async () => [] }, accounts: { get: (async () => session) as never },
    account: () => ({ list: async () => { asked += 1; return session ? { account: "me", browserSignInId: session.sign_in_id, pcs: [{ server_id: OTHER, name: "Studio", joined: true, accountOpen: true, join }] as never } : null; } }),
  });
  expect((await pcs.find(OTHER))?.candidate.browser?.signInId).toBe("i1");
  expect(shown.list().map(({ name }) => name)).toEqual(["", "Studio"]);
  // what it finds out of one stands in the list, which tries it for who asks
  const studio = (await pcs.find(OTHER))!, tries: string[] = [];
  let looked = 0;
  shown.follow(() => { looked += 1; });
  Object.defineProperty(studio, "cause", { configurable: true, get: () => "places" });
  studio.because();
  expect([shown.list().map(({ cause }) => cause), looked]).toEqual([[undefined, "places"], 1]);
  Object.defineProperty(studio, "relayed", { configurable: true, value: true });
  studio.because();
  expect([shown.list().map(({ relayed }) => relayed), looked]).toEqual([[undefined, true], 2]);
  studio.again = () => { tries.push("again"); };
  shown.list()[1]!.again!();
  expect(tries).toEqual(["again"]);
  // the account is not asked again for each one that nobody knows
  expect(await pcs.find("c".repeat(32))).toBeUndefined();
  expect(asked).toBe(1);
  session = undefined;
  window.dispatchEvent(new Event("ovis:account-session"));
  while (shown.list().length > 1) await Promise.resolve();
  expect([await pcs.find(OTHER), told]).toEqual([undefined, [OTHER]]);
});

it("holds to the sign-in that came last, whichever is read or answered last, and to the name a PC was paired under", async () => {
  jest.useFakeTimers();
  type Session = { account: string; sign_in_id: string } | undefined;
  const join = { relay: "wss://relay.test", server_public_key: "k" }, turns = async (): Promise<void> => { for (let i = 0; i < 50; i += 1) await Promise.resolve(); };
  const listOf = (id: string): never => ({ account: "me", browserSignInId: id, pcs: [{ server_id: OTHER, name: "Studio", joined: true, accountOpen: true, join }] }) as never;
  const reads: PromiseWithResolvers<Session>[] = [], asks: PromiseWithResolvers<never>[] = [];
  const next = <T>(all: PromiseWithResolvers<T>[]): Promise<T> => { const one = Promise.withResolvers<T>(); all.push(one); return one.promise; };
  const told: string[] = [], shown = new Shown(ME), first = { account: "me", sign_in_id: "i1" }, second = { account: "me", sign_in_id: "i2" }, changed = (): void => { window.dispatchEvent(new Event("ovis:account-session")); };
  const pcs = new PhonePcs(shown, (id) => { told.push(id); }, {
    devices: { list: async () => [{ server_id: OTHER, device_id: "d1", name: "Attic", relay: "wss://relay.test", server_public_key: "k", public_spki: "p" }] as never }, accounts: { get: (() => next(reads)) as never }, account: () => ({ list: () => next(asks) }),
  });
  reads[0]!.resolve(first);
  await turns();
  void pcs.find("c".repeat(32));
  await turns();
  // another signs in: that is read before a look from before it is, which says nothing any more
  changed();
  changed();
  reads[2]!.resolve(second);
  await turns();
  reads[1]!.resolve(first);
  await turns();
  expect(asks.length).toBe(2);
  // and the account, asked for the first one before, has nothing for it any more
  asks[1]!.resolve(listOf("i2"));
  await turns();
  asks[0]!.resolve(null as never);
  await turns();
  for (const read of reads) read.resolve(second);
  await turns();
  expect((await pcs.find(OTHER))?.candidate.browser?.signInId).toBe("i2");
  expect(shown.list().map(({ name }) => name)).toEqual(["", "Attic"]);
});

it("keeps nothing of a sign-in beside the list of the account's PCs, and has a sign-in without a key register one", async () => {
  jest.useFakeTimers();
  const session = { account: "me", sign_in_id: "i1", access_token: "secret-a", refresh_token: "secret-r" };
  let registers = 0;
  const pcs = new PhonePcs(new Shown(ME), () => {}, { devices: { list: async () => [] }, accounts: { get: (async () => session) as never }, account: () => ({ list: async () => ({ account: "me", browserSignInId: null, signInAgain: session, pcs: [] }) as never }), registers: async () => { registers += 1; } });
  await pcs.find(OTHER);
  const kept = localStorage.getItem("ovis:next-account-pcs")!;
  expect(JSON.parse(kept)).toMatchObject({ account: "me", pcs: [], browserSignInId: null });
  expect([kept.includes("secret"), registers > 0]).toEqual([false, true]);
});

it("takes out at its start what an earlier version kept of a sign-in, and leaves the list, whoever is signed in by then", () => {
  const list = { account: "me", pcs: [{ server_id: OTHER, name: "Studio" }], browserSignInId: null };
  localStorage.setItem("ovis:next-account-pcs", JSON.stringify({ ...list, signInAgain: { access_token: "secret-a", refresh_token: "secret-r" } }));
  new Shown(null);
  expect(JSON.parse(localStorage.getItem("ovis:next-account-pcs")!)).toEqual(list);
  localStorage.removeItem("ovis:next-account-pcs");
  new Shown(null);
  expect(localStorage.getItem("ovis:next-account-pcs")).toBeNull();
});

it("asks the account anew once a PC came to it or left it on this page", async () => {
  jest.useFakeTimers();
  const session = { account: "me", sign_in_id: "i1" }, join = { relay: "wss://relay.test", server_public_key: "k" };
  let listed = [{ server_id: OTHER, name: "Studio", joined: true, accountOpen: true, join }];
  const shown = new Shown(ME), pcs = new PhonePcs(shown, () => {}, { devices: { list: async () => [] }, accounts: { get: (async () => session) as never }, account: () => ({ list: async () => ({ account: "me", browserSignInId: "i1", pcs: listed }) as never }) });
  await pcs.find(OTHER);
  expect(shown.list().length).toBe(2);
  listed = [];
  window.dispatchEvent(new Event("ovis:account-pcs-changed"));
  for (let i = 0; i < 200 && shown.list().length > 1; i += 1) await Promise.resolve();
  expect(shown.list().length).toBe(1);
});

it("says which PCs this device is paired with by its records, and of each change though the list stays as it was", async () => {
  jest.useFakeTimers();
  const session = { account: "me", sign_in_id: "i1" }, join = { relay: "wss://relay.test", server_public_key: "k" }, row = { server_id: OTHER, device_id: "d1", name: "Studio", relay: "wss://relay.test", server_public_key: "k", public_spki: "p1" };
  let rows: object[] = [], heard = 0;
  const shown = new Shown(ME), pcs = new PhonePcs(shown, () => {}, { devices: { list: async () => rows as never }, accounts: { get: (async () => session) as never }, account: () => ({ list: async () => ({ account: "me", browserSignInId: "i1", pcs: [{ server_id: OTHER, name: "Studio", joined: true, accountOpen: true, join }] }) as never }) });
  pcs.followPairings(() => { heard += 1; });
  const open = (await pcs.find(OTHER))!, list = shown.list();
  // it is open by the account, and goes on so as another tab pairs with it
  open.isStill = () => true;
  expect(pcs.pairing(OTHER)).toBeUndefined();
  for (const [now, says] of [[[row], { deviceId: "d1", publicSpki: "p1" }], [[row], { deviceId: "d1", publicSpki: "p1" }], [[{ ...row, public_spki: "p2" }], { deviceId: "d1", publicSpki: "p2" }], [[{ ...row, device_id: null }], undefined]] as const) {
    rows = [...now];
    await pcs.look();
    expect(pcs.pairing(OTHER)).toEqual(says);
  }
  expect([heard, shown.list() === list, await pcs.find(OTHER) === open]).toEqual([3, true, true]);
});

it("takes no list that was asked for before a later one that is there already", async () => {
  jest.useFakeTimers();
  const session = { account: "me", sign_in_id: "i1" }, join = { relay: "wss://relay.test", server_public_key: "k" }, asks: PromiseWithResolvers<never>[] = [];
  const listing = (...pcs: object[]): never => ({ account: "me", browserSignInId: "i1", pcs }) as never, turns = async (): Promise<void> => { for (let i = 0; i < 100; i += 1) await Promise.resolve(); };
  const shown = new Shown(ME), pcs = new PhonePcs(shown, () => {}, { devices: { list: async () => [] }, accounts: { get: (async () => session) as never }, account: () => ({ list: () => { const one = Promise.withResolvers<never>(); asks.push(one); return one.promise; } }) });
  void pcs.find(OTHER);
  await turns();
  window.dispatchEvent(new Event("ovis:account-pcs-changed"));
  asks.at(-1)!.resolve(listing());
  await turns();
  asks[0]!.resolve(listing({ server_id: OTHER, name: "Studio", joined: true, accountOpen: true, join }));
  await turns();
  expect([asks.length, shown.list().length]).toEqual([2, 1]);
});

it("keeps no older answer over the one that another window has kept since", async () => {
  jest.useFakeTimers();
  const session = { account: "me", sign_in_id: "i1" }, late = Promise.withResolvers<never>(), listing = (...names: string[]): never => ({ account: "me", browserSignInId: "i1", pcs: names.map((name) => ({ server_id: OTHER, name })) }) as never;
  const open = (list: () => Promise<never>): PhonePcs => new PhonePcs(new Shown(ME), () => {}, { devices: { list: async () => [] }, accounts: { get: (async () => session) as never }, account: () => ({ list }) });
  const slow = open(() => late.promise).find("c".repeat(32));
  for (let i = 0; i < 50; i += 1) await Promise.resolve();
  jest.advanceTimersByTime(500);
  await open(async () => listing()).find("c".repeat(32));
  late.resolve(listing("Studio"));
  await slow;
  expect(JSON.parse(localStorage.getItem("ovis:next-account-pcs")!)).toMatchObject({ pcs: [] });
});

describe("a PC and a client of two versions", () => {
  const all = globalThis as { __APP_VERSION__?: string; __ovisAppShell?: unknown };
  beforeEach(() => { all.__APP_VERSION__ = "0.6.0"; });
  afterEach(() => { delete all.__APP_VERSION__; delete all.__ovisAppShell; });
  const meets = async (server: object) => {
    const said = { told: 0, closed: 0, leaves: [] as string[] };
    const pc = new PhonePc({ server_id: "a".repeat(32) } as OtherPcCandidate, () => { said.told += 1; }, () => async () => ({ route: "relay", server: { version: "0.6.0", relayProtocol: 1, ...server }, fetch: async () => stream(), close: () => { said.closed += 1; } }) as unknown as OtherPcTransport,
      undefined, (version) => { said.leaves.push(version); return version === "0.7.0"; });
    return { pc, said, status: (await pc.fetch("/v1/events")).status };
  };

  it("tells an app that the PC takes no more, which is not the PC's fault, and holds no page of app.ovis.sh to that", async () => {
    const newer = { version: "0.8.0", minSupportedClient: "0.6.1" };
    expect((await meets(newer)).status).toBe(200);
    all.__ovisAppShell = { bundled: true, platform: "ios" };
    const { pc, said, status } = await meets(newer);
    expect({ status, why: pc.why, cause: pc.cause, ...said }).toEqual({ status: 503, why: "app-older", cause: "other", told: 1, closed: 1, leaves: [] });
    expect((await meets({ ...newer, minSupportedClient: "0.6.0" })).status).toBe(200);
  });

  it("asks a PC again that was updated while its connection was down", async () => {
    all.__ovisAppShell = { bundled: true, platform: "ios" };
    const { pc, updates, route, told, asked } = reached(stream);
    expect((await pc.fetch("/v1/events")).status).toBe(200);
    route(undefined);
    updates({ version: "0.8.0", relayProtocol: 1, minSupportedClient: "0.6.1" });
    expect([pc.why, told()]).toEqual([undefined, 0]);
    route("relay");
    expect([pc.why, told()]).toEqual(["app-older", 1]);
    await Promise.resolve();
    expect((await pc.fetch("/v1/panes/p1/message", { method: "POST" })).status).toBe(503);
    expect(asked).toEqual(["/v1/events"]);
  });

  it("goes no further with a PC of another relay protocol, and knows which of the two is the old one", async () => {
    for (const [version, why, status] of [["0.7.0", "app-older", 503], ["0.5.0", "pc-older", 409], ["0.6.0", "needs-update", 409]] as const) {
      const met = await meets({ version, relayProtocol: 2 });
      expect([met.pc.why, met.status, met.said.told, met.said.closed]).toEqual([why, status, 1, 1]);
    }
  });

  it("leaves for the page of now before anything is sent to a PC that is newer, and asks for it once", async () => {
    const left = await meets({ version: "0.7.0" });
    expect([left.status, left.said.closed, left.said.leaves, left.said.told]).toEqual([503, 1, ["0.7.0"], 0]);
    left.pc.again();
    expect((await left.pc.fetch("/v1/events")).status).toBe(200);
    expect(left.said.leaves).toEqual(["0.7.0"]);
    // the app has no newer page to go for
    all.__ovisAppShell = { bundled: true, platform: "android" };
    expect((await meets({ version: "0.7.0" })).said.leaves).toEqual([]);
  });

  it("loads the page anew once for each version of a PC in a tab, and not where that cannot be written down", () => {
    const had = Object.getOwnPropertyDescriptor(globalThis, "window"), kept = new Map<string, string>(), loads: (string | null)[] = [], load = async (id: string | null) => { loads.push(id); };
    const tab = (sessionStorage: object): void => { Object.defineProperty(globalThis, "window", { configurable: true, value: { sessionStorage } }); };
    try {
      tab({ getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); } });
      const goes = (version: string): boolean => loadedAnew("pc", version, () => false, load);
      expect([goes("0.7.0"), goes("0.7.0"), goes("0.7.1")]).toEqual([true, false, true]);
      tab({ getItem: () => null, setItem: () => { throw new Error("private"); } });
      expect(goes("0.8.0")).toBe(false);
      expect(loads).toEqual(["pc", "pc"]);
    } finally { if (had) Object.defineProperty(globalThis, "window", had); else Reflect.deleteProperty(globalThis, "window"); }
  });

  it("stays where somebody began to type while the page of now was being got", async () => {
    const names = ["window", "navigator", "caches"] as const, had = names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
    let loads = 0, typed = false, got = Promise.withResolvers<void>();
    const give = (name: string, value: object): void => { Object.defineProperty(globalThis, name, { configurable: true, value }); };
    try {
      give("window", { location: { reload: () => { loads += 1; } } });
      give("navigator", { serviceWorker: { getRegistration: async () => ({ update: () => got.promise }) } });
      give("caches", { open: async () => ({ put: async () => {} }) });
      const stays = reloadPage("pc", () => typed);
      typed = true;
      got.resolve();
      await stays;
      expect(loads).toBe(0);
      [typed, got] = [false, Promise.withResolvers<void>()];
      const goes = reloadPage("pc", () => typed);
      got.resolve();
      await goes;
      expect(loads).toBe(1);
    } finally { for (const [name, was] of had) if (was) Object.defineProperty(globalThis, name, was); else Reflect.deleteProperty(globalThis, name); }
  });
});
