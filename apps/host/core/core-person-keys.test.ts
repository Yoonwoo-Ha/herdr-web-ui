import { afterEach, expect, it, mock, spyOn } from "bun:test";
import * as client from "../herdr/client.ts";
import type { ServerMessage } from "../../../packages/protocol/protocol.ts";
import { type Client, connectionData } from "./connections.ts";
import { createInputLane } from "./input.ts";
import { KEY_SETTLE_MS, TYPED_SETTLE_MS } from "../index.ts";
import { CoreAttachSession } from "../herdr-core/attach-session.ts";
import { FRAME_AUTOMATIC_INPUT, FRAME_DATA, HcConnection } from "../../../packages/hc/connection.ts";
import { FakeHcCore } from "../../../packages/hc/core.fake.ts";

afterEach(() => mock.restore());

/**
 * A person's named keys (the key bar's, a sticky Ctrl or Alt chord) on herdr-core, through a real attach on the fake
 * hc. hc's `terminal.keys` holds a key until nobody has typed for HC_QUIET_MS (3 s): the person's own key waited
 * behind their own typing (#6311). The fake does not model that hold, so these check the path, the frames and the
 * order of what happened: the program's input, the settle timer (Bun.sleep, observed, never waited out) and herdr's
 * RPCs, as `events` records them.
 */
async function attachedLane() {
  const core = new FakeHcCore();
  const terminal = core.spawn({ argv: ["sh"] }).address;
  // what hc 0.1.23's first paint says of a program that set no kitty flags (the fake supplies no screen of its own)
  core.setPaint(terminal, { body: "\x1b[=0;1u\x1b[?1049l\x1b[=0;1u" });
  const program = core.program(terminal);
  const events: string[] = [];
  let eventWait: { match: (event: string) => boolean; done: () => void } | null = null;
  const record = (event: string) => {
    events.push(event);
    if (eventWait?.match(event)) eventWait.done();
  };
  let received = "";
  let reached: { want: string; done: () => void } | null = null;
  program.onInput = (bytes) => {
    const text = Buffer.from(bytes).toString("latin1");
    received += text;
    record(`program ${JSON.stringify(text)}`);
    if (reached && received.endsWith(reached.want)) reached.done();
  };
  let heard = "";
  let heardWait: { want: string; done: () => void } | null = null;
  const painted = Promise.withResolvers<void>();
  const pipe = core.transport();
  const waiting: Uint8Array[] = [];
  let blocked = false;
  const hc = new HcConnection(() => ({
    ...pipe,
    write(bytes) { if (blocked) waiting.push(bytes); else pipe.write(bytes); },
  }));
  const session = new CoreAttachSession({
    hc, terminal, cols: 80, rows: 24,
    onData: (data) => { heard += data; if (heardWait && heard.includes(heardWait.want)) heardWait.done(); },
    onPaintEnd: () => painted.resolve(), onExit: () => {},
  });
  await painted.promise;
  const viewer = core.viewers(terminal)[0]!;
  spyOn(Bun, "sleep").mockImplementation(async (ms) => { record(`settle ${Number(ms) > 0 ? "wait" : "none"}`); });
  spyOn(client, "paneSendKeys").mockImplementation(async (_pane, keys) => { record(`herdr keys ${keys.join(",")}`); });
  spyOn(client, "paneSendText").mockImplementation(async (_pane, text) => { record(`herdr text ${JSON.stringify(text)}`); });
  const receipts: [number, boolean][] = [];
  const socket: Client = {
    data: connectionData({ deviceId: undefined, readOnly: false }), readyState: WebSocket.OPEN, getBufferedAmount: () => 0, close: () => {},
    send(raw: string) {
      const frame = JSON.parse(raw) as ServerMessage;
      if (frame.type === "input-result") { receipts.push([frame.id, frame.ok]); record(`receipt ${frame.id}`); }
      return 1;
    },
  };
  const facts = { attached: true, origin: true, sameAttachment: true, samePty: true, sameClaim: true, claimed: true, member: true, ready: true, held: false, currentHeld: false, mirror: false, cols: 80 };
  const sighting = { origin: "attach", pty: session, claim: "claim", facts: () => facts, write: (data: string, automatic?: boolean) => session.write(data, automatic) };
  const { inputFrames, serialize } = createInputLane({
    TYPED_SETTLE_MS, KEY_SETTLE_MS, clients: new Set([socket]), sight: () => sighting, poke: () => {},
    terminalAttach: async () => false, terminalAttachKnown: () => true, captureLifetime: () => () => true, mayType: () => true, authorizeSocket: () => {},
  });
  return {
    session, events, serialize, receipts,
    block() { blocked = true; },
    release() { for (const bytes of waiting.splice(0)) pipe.write(bytes); },
    lose: () => pipe.kill(),
    finish: () => program.exit(0),
    checks: () => core.calls().filter(call => call.method === "terminal.get").length,
    received: () => received,
    /** the input frames this attach's viewer sent hc, as `KIND@channel "bytes"` */
    frames: () => core.log.flatMap((entry) => entry.what === "frame" && entry.from === "viewer" && entry.viewer === viewer.viewer
      && (entry.kind === FRAME_DATA || entry.kind === FRAME_AUTOMATIC_INPUT)
      ? [`${entry.kind === FRAME_DATA ? "DATA" : "AUTOMATIC"}@${entry.channel === viewer.channel ? "person" : entry.channel} ${JSON.stringify(Buffer.from(entry.payload).toString("latin1"))}`] : []),
    type: (text: string, id?: number) => inputFrames.input(socket, { type: "input", pane_id: "w:p1", text, ...(id !== undefined && { id }) }),
    reply: (text: string) => inputFrames.input(socket, { type: "input", pane_id: "w:p1", text, automatic: true }),
    keys: (keys: string[], id?: number) => inputFrames.keys(socket, { type: "keys", pane_id: "w:p1", keys, ...(id !== undefined && { id }) }),
    /** an event `match` takes has happened */
    happened: (match: (event: string) => boolean) => {
      const { promise, resolve } = Promise.withResolvers<void>();
      eventWait = { match, done: resolve };
      if (events.some(match)) resolve();
      return promise;
    },
    /** the program prints `text`, and the attach has heard it */
    prints: (text: string) => {
      const { promise, resolve } = Promise.withResolvers<void>();
      heardWait = { want: text, done: resolve };
      if (heard.includes(text)) resolve();
      program.output(text);
      return promise;
    },
    /** the program has read input ending in `bytes` */
    reads: (bytes: string) => {
      const { promise, resolve } = Promise.withResolvers<void>();
      reached = { want: bytes, done: resolve };
      if (received.endsWith(bytes)) resolve();
      return promise;
    },
  };
}

const MODES = [
  { mode: "legacy", program: "", bytes: ["\x1b", "\x03", "\x1b[A"] },
  { mode: "DECCKM", program: "\x1b[?1h", bytes: ["\x1b", "\x03", "\x1bOA"] },
  { mode: "kitty", program: "\x1b[>1u", bytes: ["\x1b[27u", "\x1b[99;5u", "\x1b[A"] },
] as const;

for (const { mode, program, bytes } of MODES) {
  it(`types a person's Esc, Ctrl+C and Up right after their typing as DATA on their attach in ${mode} mode, with no settle and no herdr RPC`, async () => {
    const lane = await attachedLane();
    if (program) await lane.prints(`${program}$ `);
    lane.type("abc");
    await lane.keys(["Escape"]);
    await lane.keys(["ctrl+c"]);
    await lane.keys(["up"]);
    await lane.reads(bytes.join(""));
    expect(lane.events).toEqual([`program "abc"`, ...bytes.map((key) => `program ${JSON.stringify(key)}`)]);
    expect(lane.frames()).toEqual([`DATA@person "abc"`, ...bytes.map((key) => `DATA@person ${JSON.stringify(key)}`)]);
    lane.session.kill();
  });
}

it("types the person's Escape as DATA and the terminal's own reply as AUTOMATIC_INPUT, both on the person's attach", async () => {
  const lane = await attachedLane();
  await lane.keys(["Escape"]);
  lane.reply("\x1b[12;40R");
  await lane.reads("\x1b[12;40R");
  expect(lane.frames()).toEqual([`DATA@person "\\u001b"`, `AUTOMATIC@person "\\u001b[12;40R"`]);
  lane.session.kill();
});

it("types keys whose bytes look like a terminal's reply as they are, never read as one (legacy Alt+[ then I is ESC [ I, a focus-in)", async () => {
  const lane = await attachedLane();
  await lane.keys(["alt+[", "shift+i"]);
  // typed straight into the attach behind them: once the program has it, it has everything before it
  lane.type("z");
  await lane.reads("z");
  expect(lane.frames()).toEqual([`DATA@person "\\u001b[I"`, `DATA@person "z"`]);
  lane.session.kill();
});

it("keeps a key and the typing that comes before its turn on the person's attach, in order", async () => {
  const lane = await attachedLane();
  const blocked = Promise.withResolvers<void>();
  const before = lane.serialize("w:p1", () => blocked.promise);
  const key = lane.keys(["left"]);
  lane.type("b");
  blocked.resolve();
  await before;
  await key;
  // b reached the program, or herdr: whichever way it went, it went
  await lane.happened((event) => event.endsWith(`"b"`));
  expect(lane.events).toEqual([`program "\\u001b[D"`, `program "b"`]);
  expect(lane.frames()).toEqual([`DATA@person "\\u001b[D"`, `DATA@person "b"`]);
  lane.session.kill();
});

it("types a person's text queued behind a key on their attach as they wrote it, though it looks like a terminal's reply", async () => {
  const lane = await attachedLane();
  const blocked = Promise.withResolvers<void>();
  const before = lane.serialize("w:p1", () => blocked.promise);
  const key = lane.keys(["left"]);
  // a paste of five bytes, not tagged automatic: ESC [ I in it is the person's, no focus-in
  lane.type("a\x1b[Ib");
  blocked.resolve();
  await before;
  await key;
  await lane.happened((event) => event.startsWith("program") && event.endsWith(`b"`));
  expect(lane.frames()).toEqual([`DATA@person "\\u001b[D"`, `DATA@person "a\\u001b[Ib"`]);
  expect(lane.events).toEqual([`program "\\u001b[D"`, `program "a\\u001b[Ib"`]);
  lane.session.kill();
});

it("leaves a key to hc's terminal.keys once the attach was paused, resumed or not, after the settle that lets the typing before it land", async () => {
  const lane = await attachedLane();
  // the clock stands still from the typing on: the settle after it is due however the test is scheduled
  spyOn(Date, "now").mockReturnValue(Date.now());
  lane.type("abc");
  await lane.reads("abc");
  lane.session.pause();
  await lane.keys(["ctrl+c"]);
  expect(lane.events).toEqual([`program "abc"`, "settle wait", "herdr keys ctrl+c"]);
  // resumed: what hc sent meanwhile may still be on its way, so the modes stay stale for the rest of the attach
  lane.session.resume();
  await lane.keys(["ctrl+c"]);
  expect(lane.events).toEqual([`program "abc"`, "settle wait", "herdr keys ctrl+c", "settle wait", "herdr keys ctrl+c"]);
  expect(lane.frames()).toEqual([`DATA@person "abc"`]);
  lane.session.kill();
});

it("types a person's lone Left right after their typing at once in the program's cursor mode, on an attach that was paused once and caught up", async () => {
  const lane = await attachedLane();
  lane.session.pause();
  // the program turns DECCKM on while the stream is paused, and the attach has heard it by the time the person types
  const caughtUp = lane.prints("\x1b[?1h$ ");
  lane.session.resume();
  await caughtUp;
  lane.type("abc");
  // the viewer's terminal still believed in normal cursor mode
  lane.type("\x1b[D");
  await lane.happened((event) => event === `program "\\u001bOD"` || event.startsWith("herdr keys"));
  expect(lane.events).toEqual([`program "abc"`, `program "\\u001bOD"`]);
  expect(lane.frames()).toEqual([`DATA@person "abc"`, `DATA@person "\\u001bOD"`]);
  lane.session.kill();
});

it("writes a person's lone Left at once on an attach that was paused once, and the paste right after it arrives behind it", async () => {
  const lane = await attachedLane();
  lane.session.pause();
  lane.session.resume();
  await lane.prints("$ ");
  lane.type("\x1b[D");
  lane.type("echo hi");
  await lane.happened((event) => event === `program "echo hi"` || event.startsWith("herdr") || event.startsWith("settle"));
  expect(lane.events).toEqual([`program "\\u001b[D"`, `program "echo hi"`]);
  expect(lane.frames()).toEqual([`DATA@person "\\u001b[D"`, `DATA@person "echo hi"`]);
  lane.session.kill();
});

it("leaves a key Ovis cannot type in the program's modes to hc, after the settle, in its turn after the typing before it", async () => {
  const lane = await attachedLane();
  await lane.prints("\x1b[>15u$ ");
  // the clock stands still from the typing on: the settle after it is due however the test is scheduled
  spyOn(Date, "now").mockReturnValue(Date.now());
  lane.type("abc");
  await lane.keys(["ctrl+c"]);
  expect(lane.events).toEqual([`program "abc"`, "settle wait", "herdr keys ctrl+c"]);
  expect(lane.frames()).toEqual([`DATA@person "abc"`]);
  lane.session.kill();
});

it("does not confirm input or named keys when hc connect exits with their bytes still in its pipe", async () => {
  const lane = await attachedLane();
  lane.block();
  lane.type("a", 1);
  await lane.keys(["up"], 2);
  lane.lose();
  await lane.session.exited;
  expect(lane.received()).toBe("");
  await lane.happened(event => event === "receipt 2");
  expect(lane.receipts).toEqual([[1, false], [2, false]]);
});

it("confirms only the bytes hc has taken, without holding subsequent typing for the receipt", async () => {
  const lane = await attachedLane();
  lane.block();
  lane.type("a", 1);
  lane.type("b", 2);
  await lane.serialize("w:p1", () => {});
  expect(lane.receipts).toEqual([]);
  lane.release();
  await lane.happened(event => event === "receipt 2");
  expect(lane.receipts).toEqual([[1, true], [2, true]]);
  expect(lane.received()).toBe("ab");
  expect(lane.checks()).toBe(1);
  await lane.keys(["left"], 3);
  lane.type("z", 4);
  await lane.serialize("w:p1", () => {});
  expect(lane.receipts).toHaveLength(2);
  lane.release();
  expect(lane.received()).toBe("ab\x1b[Dz");
  await lane.happened(event => event === "receipt 3");
  expect(lane.receipts).toHaveLength(3);
  lane.release();
  await lane.happened(event => event === "receipt 4");
  expect(lane.receipts).toEqual([[1, true], [2, true], [3, true], [4, true]]);
  lane.lose();
  await lane.session.exited;
});

it("does not take an answer on a closed attach as proof of a key", async () => {
  const lane = await attachedLane();
  lane.block();
  lane.type("x", 1);
  await lane.serialize("w:p1", () => {});
  lane.finish();
  await lane.session.exited;
  lane.release();
  await lane.happened(event => event === "receipt 1");
  expect(lane.receipts).toEqual([[1, false]]);
  lane.lose();
});
