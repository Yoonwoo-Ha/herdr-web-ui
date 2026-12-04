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

const offer = { v: 1 as const, server_id: PC, server_public_key: "key", relay: SEOUL_RELAY };
type Options = Pick<RelayChannelOptions, "carrier" | "race" | "onRelay">;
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
