import { afterEach, expect, it, jest } from "bun:test";
import { openRelayChannelWithFallback, pingRelays, raceRelays, RelayPcOfflineError, RelayRefusedError, RelayUnreachableError } from "../../../shared/relay-channel.ts";
import type { RelayChannel, RelayChannelOptions } from "../../../shared/relay-channel.ts";
import { MuxProtocolError } from "../../../shared/relay-mux.ts";
import { GLOBAL_RELAY, SEOUL_RELAY } from "../../../shared/relay-regions.ts";
import { PING, relayStubs } from "./relayRace.fixture.ts";

afterEach(() => { jest.useRealTimers(); });

const PC = "12".repeat(16);

it("keeps the socket whose pong comes back first and closes every other one with nothing but the ping sent", async () => {
  const relays = relayStubs();
  const race = raceRelays(PC, [GLOBAL_RELAY, SEOUL_RELAY], relays.socket, 10_000);
  await Promise.all([relays.at(GLOBAL_RELAY).pinged.promise, relays.at(SEOUL_RELAY).pinged.promise]);
  relays.at(SEOUL_RELAY).pong();
  const won = await race;
  expect([won.relay, won.socket]).toEqual([SEOUL_RELAY, relays.at(SEOUL_RELAY)]);
  expect(JSON.parse(won.assigned)).toEqual({ type: "assigned", connection_id: "ab".repeat(16) });
  expect(relays.at(SEOUL_RELAY).closed).toBeNull();
  expect(relays.at(GLOBAL_RELAY).closed).toBe(4000);
  expect(relays.at(GLOBAL_RELAY).sent).toEqual([PING]);
  expect(relays.at(SEOUL_RELAY).sent).toEqual([PING]);
  expect(relays.at(SEOUL_RELAY).url).toBe(`${SEOUL_RELAY}/v1/ws?server_id=${PC}&role=client&v=1`);
  // a pong that comes back late changes nothing
  relays.at(GLOBAL_RELAY).pong();
  expect(relays.at(SEOUL_RELAY).closed).toBeNull();
});

it("fails with the first relay's own failure when every relay failed", async () => {
  const relays = relayStubs([], () => false);
  const race = raceRelays(PC, [SEOUL_RELAY, GLOBAL_RELAY], relays.socket, 10_000);
  relays.at(GLOBAL_RELAY).end(1006);
  relays.at(SEOUL_RELAY).end(1013);
  const error = await race.catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(RelayRefusedError);
  expect((error as RelayRefusedError).closeCode).toBe(1013);
});

it("goes on with the relays left when one fails, and reads a relay that says something else first as failed", async () => {
  const relays = relayStubs([], (origin) => origin !== SEOUL_RELAY);
  const race = raceRelays(PC, [SEOUL_RELAY, GLOBAL_RELAY], relays.socket, 10_000);
  relays.at(SEOUL_RELAY).deliver(JSON.stringify({ type: "wrong" }));
  await relays.at(GLOBAL_RELAY).pinged.promise;
  relays.at(GLOBAL_RELAY).pong();
  expect((await race).relay).toBe(GLOBAL_RELAY);
  expect(relays.at(SEOUL_RELAY).closed).toBe(4000);
});

it("opens the others only once the first had its head start, and never when its pong came back in time", async () => {
  jest.useFakeTimers();
  const relays = relayStubs();
  const race = raceRelays(PC, [SEOUL_RELAY, GLOBAL_RELAY], relays.socket, 10_000, undefined, 300);
  await relays.at(SEOUL_RELAY).pinged.promise;
  expect([...relays.made.keys()]).toEqual([SEOUL_RELAY]);
  jest.advanceTimersByTime(300);
  await relays.at(GLOBAL_RELAY).pinged.promise;
  relays.at(SEOUL_RELAY).pong();
  expect((await race).relay).toBe(SEOUL_RELAY);

  const quick = relayStubs();
  const won = raceRelays(PC, [SEOUL_RELAY, GLOBAL_RELAY], quick.socket, 10_000, undefined, 300);
  await quick.at(SEOUL_RELAY).pinged.promise;
  quick.at(SEOUL_RELAY).pong();
  expect((await won).relay).toBe(SEOUL_RELAY);
  jest.advanceTimersByTime(300);
  expect([...quick.made.keys()]).toEqual([SEOUL_RELAY]);
});

it("calls a race no relay answered within its time silent, and ends it on abort, every socket closed", async () => {
  jest.useFakeTimers();
  const relays = relayStubs();
  const race = raceRelays(PC, [SEOUL_RELAY, GLOBAL_RELAY], relays.socket, 5_000);
  await relays.at(GLOBAL_RELAY).pinged.promise;
  jest.advanceTimersByTime(5_000);
  const silent = await race.catch((caught: unknown) => caught);
  expect(silent).toBeInstanceOf(RelayUnreachableError);
  expect((silent as RelayUnreachableError).silent).toBe(true);
  expect([relays.at(SEOUL_RELAY).closed, relays.at(GLOBAL_RELAY).closed]).toEqual([4000, 4000]);

  const abort = new AbortController();
  const again = relayStubs();
  const aborted = raceRelays(PC, [SEOUL_RELAY, GLOBAL_RELAY], again.socket, 5_000, abort.signal);
  abort.abort();
  expect(await aborted.catch((caught: unknown) => (caught as Error).name)).toBe("AbortError");
  expect([again.at(SEOUL_RELAY).closed, again.at(GLOBAL_RELAY).closed]).toEqual([4000, 4000]);
});

it("measures each relay's ping on the clock it is given and closes every socket, answered or not", async () => {
  jest.useFakeTimers();
  let now = 0;
  const relays = relayStubs();
  const measured = pingRelays(PC, [GLOBAL_RELAY, SEOUL_RELAY], relays.socket, 3_000, undefined, () => now);
  await Promise.all([relays.at(GLOBAL_RELAY).pinged.promise, relays.at(SEOUL_RELAY).pinged.promise]);
  now = 4;
  relays.at(SEOUL_RELAY).pong();
  await Promise.resolve();
  jest.advanceTimersByTime(3_000);
  expect([...await measured]).toEqual([[SEOUL_RELAY, 4]]);
  expect([relays.at(SEOUL_RELAY).closed, relays.at(GLOBAL_RELAY).closed]).toEqual([4000, 4000]);
  expect([relays.at(SEOUL_RELAY).sent, relays.at(GLOBAL_RELAY).sent]).toEqual([[PING], [PING]]);
});

it("lets a relay that says the PC is not connected win the race only when no other relay can", async () => {
  const away = { pc_online: false };
  // another relay that has the PC wins, though the one without it answered first
  const second = relayStubs([], (origin) => origin === SEOUL_RELAY ? away : { pc_online: true });
  const preferred = raceRelays(PC, [SEOUL_RELAY, GLOBAL_RELAY], second.socket, 10_000);
  await Promise.all([second.at(SEOUL_RELAY).pinged.promise, second.at(GLOBAL_RELAY).pinged.promise]);
  second.at(SEOUL_RELAY).pong();
  await Promise.resolve();
  second.at(GLOBAL_RELAY).pong();
  expect((await preferred).relay).toBe(GLOBAL_RELAY);
  expect([second.at(SEOUL_RELAY).closed, second.at(SEOUL_RELAY).sent]).toEqual([4000, [PING]]);

  // with every other relay failed, the one without the PC is still the way in
  const failing = relayStubs([], (origin) => origin === SEOUL_RELAY ? away : false);
  const left = raceRelays(PC, [SEOUL_RELAY, GLOBAL_RELAY], failing.socket, 10_000);
  await failing.at(SEOUL_RELAY).pinged.promise;
  failing.at(SEOUL_RELAY).pong();
  failing.at(GLOBAL_RELAY).end(1006);
  expect((await left).relay).toBe(SEOUL_RELAY);
  expect(failing.at(SEOUL_RELAY).closed).toBeNull();

  // when none has the PC, the first one listed
  const none = relayStubs([], () => away);
  const first = raceRelays(PC, [SEOUL_RELAY, GLOBAL_RELAY], none.socket, 10_000);
  await Promise.all([none.at(SEOUL_RELAY).pinged.promise, none.at(GLOBAL_RELAY).pinged.promise]);
  none.at(GLOBAL_RELAY).pong();
  await Promise.resolve();
  none.at(SEOUL_RELAY).pong();
  expect((await first).relay).toBe(SEOUL_RELAY);
  expect(none.at(GLOBAL_RELAY).closed).toBe(4000);

  // a relay kept aside whose socket has since closed is no way in at all
  const dropped = relayStubs([], (origin) => origin === SEOUL_RELAY ? away : false);
  const gone = raceRelays(PC, [SEOUL_RELAY, GLOBAL_RELAY], dropped.socket, 10_000);
  await dropped.at(SEOUL_RELAY).pinged.promise;
  dropped.at(SEOUL_RELAY).pong();
  await Promise.resolve();
  dropped.at(SEOUL_RELAY).end(1006);
  dropped.at(GLOBAL_RELAY).end(1006);
  expect(await gone.catch((caught: unknown) => caught)).toBeInstanceOf(RelayUnreachableError);
});

it("ends a race on its time with the relay that has no PC rather than none, and opens the rest at once when the first has none", async () => {
  jest.useFakeTimers();
  const relays = relayStubs([], (origin) => origin === SEOUL_RELAY ? { pc_online: false } : true);
  const race = raceRelays(PC, [SEOUL_RELAY, GLOBAL_RELAY], relays.socket, 5_000, undefined, 300);
  await relays.at(SEOUL_RELAY).pinged.promise;
  relays.at(SEOUL_RELAY).pong();
  // no head start is waited out for a relay that already said the PC is not there
  await (await relays.opened(GLOBAL_RELAY)).pinged.promise;
  jest.advanceTimersByTime(5_000);
  expect((await race).relay).toBe(SEOUL_RELAY);
  expect(relays.at(GLOBAL_RELAY).closed).toBe(4000);
});

const offer = { v: 1 as const, server_id: PC, server_public_key: "key", relay: SEOUL_RELAY };
type Options = Pick<RelayChannelOptions, "carrier" | "race" | "onRelay" | "leavePcOffline">;

it("lets the first attempt leave a relay without the PC at once only while another relay is left to try", async () => {
  const leave: (boolean | undefined)[] = [];
  const opened = await openRelayChannelWithFallback<Options>(offer, {}, async (_offer, options) => {
    options.onRelay?.(options.carrier ?? SEOUL_RELAY, [SEOUL_RELAY, GLOBAL_RELAY]);
    leave.push(options.leavePcOffline?.());
    if (leave.length === 1) throw new RelayPcOfflineError();
    return channel;
  });
  // the first may leave (the global relay is left); the last keeps its full wait
  expect(leave).toEqual([true, false]);
  expect(opened).toMatchObject({ relay: GLOBAL_RELAY, missed: SEOUL_RELAY });

  const alone: (boolean | undefined)[] = [];
  const selfHosted = { ...offer, relay: "wss://relay.example" };
  await expect(openRelayChannelWithFallback<Options>(selfHosted, {}, async (_offer, options) => {
    options.onRelay?.(selfHosted.relay, [selfHosted.relay]);
    alone.push(options.leavePcOffline?.());
    throw new RelayPcOfflineError();
  }, selfHosted.relay)).rejects.toBeInstanceOf(RelayPcOfflineError);
  expect(alone).toEqual([false]);

  const frozen: (boolean | undefined)[] = [];
  await openRelayChannelWithFallback<Options>(offer, {}, async (_offer, options) => {
    options.onRelay?.(SEOUL_RELAY, [SEOUL_RELAY, GLOBAL_RELAY]);
    frozen.push(options.leavePcOffline?.());
    return channel;
  }, SEOUL_RELAY, () => false);
  expect(frozen).toEqual([false]);
});
const channel = { close() {} } as unknown as RelayChannel;

it("opens once more through the next relay raced when the one that won had nobody for the PC", async () => {
  const asked: Options[] = [];
  const opened = await openRelayChannelWithFallback<Options>(offer, {}, async (_offer, options) => {
    asked.push(options);
    if (asked.length === 1) {
      options.onRelay?.(GLOBAL_RELAY, [SEOUL_RELAY, GLOBAL_RELAY]);
      throw new RelayPcOfflineError();
    }
    return channel;
  });
  expect(asked.map((options) => [options.carrier, options.race])).toEqual([[undefined, true], [undefined, false]]);
  expect(opened).toEqual({ channel, relay: SEOUL_RELAY, candidates: [SEOUL_RELAY, GLOBAL_RELAY], missed: GLOBAL_RELAY });
});

it("tells the relay a race won, and opens nowhere else when the race found none answering or the PC refused", async () => {
  const won = await openRelayChannelWithFallback<Options>(offer, {}, async (_offer, options) => {
    options.onRelay?.(GLOBAL_RELAY, [SEOUL_RELAY, GLOBAL_RELAY]);
    return channel;
  });
  expect(won).toEqual({ channel, relay: GLOBAL_RELAY, candidates: [SEOUL_RELAY, GLOBAL_RELAY] });
  for (const [told, failure] of [[null, new RelayUnreachableError(null, true)], [SEOUL_RELAY, new MuxProtocolError("auth_failed", "no")]] as const) {
    let attempts = 0;
    await expect(openRelayChannelWithFallback<Options>(offer, {}, async (_offer, options) => {
      attempts++;
      options.onRelay?.(told, [SEOUL_RELAY, GLOBAL_RELAY]);
      throw failure;
    })).rejects.toBe(failure);
    expect(attempts).toBe(1);
  }
});

it("falls back from a regional relay as before through an open that tells no race", async () => {
  const asked: Options[] = [];
  const opened = await openRelayChannelWithFallback<Options>(offer, {}, async (_offer, options) => {
    asked.push(options);
    if (asked.length === 1) throw new RelayUnreachableError(null, true);
    return channel;
  }, GLOBAL_RELAY);
  expect(asked.map((options) => [options.carrier, options.race])).toEqual([[GLOBAL_RELAY, true], [undefined, false]]);
  expect(opened).toEqual({ channel, relay: SEOUL_RELAY, candidates: [GLOBAL_RELAY, SEOUL_RELAY], missed: GLOBAL_RELAY });
});
