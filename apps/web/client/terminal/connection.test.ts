import { afterEach, beforeEach, expect, it, jest, spyOn } from "bun:test";
import type { TerminalWord } from "../../../../packages/wire/v1.ts";
import { type Screen, TerminalConnection } from "./connection.ts";

/** What was typed into the terminal, whether an agent runs there, which question the list of its PC tells of (undefined: that is not here), and whether the screen asks for a password. */
let typed: string, agent: boolean, question: string | null | undefined, hides: boolean;
/** The line to the PC: whether one gets through, and what waits on a slow one. */
let up: boolean, slow: (() => void)[] | null, sockets: Socket[], line: TerminalConnection;
/** It is a console of Windows. */
let windows: boolean;
/** How much was typed before this viewer came. */
let from: number;
/** What the PC tells whoever comes back, where it goes on from what was shown there; null: a whole new screen. */
let goesOn: ((socket: Socket) => void) | null;

/** The connection of the browser, with the PC behind it. */
class Socket {
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  readyState = 1;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(url: string) {
    sockets.push(this);
    setTimeout(() => {
      if (!up) return this.cut();
      const known = new URL(url).searchParams.has("mark");
      if (!known) from = typed.length;
      this.says({ type: "here", mark: "one", typed: known ? typed.length - from : null, goes_on: known && goesOn !== null, types: true, ...windows && { console: true } });
      if (known && goesOn) return goesOn(this);
      this.shows("$ ");
    });
  }
  shows(text: string): void {
    this.says({ type: "screen", columns: 80, rows: 24, yours: false });
    this.prints(text);
    this.says({ type: "shown" });
  }
  says(word: TerminalWord): void { this.onmessage?.({ data: JSON.stringify(word) }); }
  prints(text: string): void { this.onmessage?.({ data: new TextEncoder().encode(text).buffer }); }
  send(said: string | Uint8Array): void {
    const comes = (): void => {
      if (typeof said !== "string") typed += new TextDecoder().decode(said);
      if (typeof said !== "string" || said.includes("there")) this.says({ type: "typed", bytes: typed.length - from });
    };
    if (slow) slow.push(comes); else queueMicrotask(comes);
  }
  close(): void { this.onmessage = null; }
  cut(): void { this.close(); this.onclose?.(); }
}

const real = Date.now.bind(Date), clock = spyOn(Date, "now"), before = { window: globalThis.window, document: globalThis.document, location: globalThis.location, WebSocket: globalThis.WebSocket };
/** Time that has gone by, though nobody waits for it here. */
let ahead = 0;
beforeEach(async () => {
  [typed, agent, question, hides, up, slow, sockets, goesOn, windows] = ["", true, null, false, true, null, [], null, false];
  clock.mockImplementation(() => real() + ahead);
  Object.assign(globalThis, { window: new EventTarget(), document: Object.assign(new EventTarget(), { hidden: false, hasFocus: () => true }), location: { origin: "http://desk.test" }, WebSocket: Socket });
  opens();
  await there();
});
afterEach(() => { for (const one of lines.splice(0)) one.close(); clock.mockReset(); Object.assign(globalThis, before); });

/** All that a test opened: one that is left open would find in the next test that the machine slept, and begin all anew there. */
const lines: TerminalConnection[] = [];
const opens = (left?: number, screen: Screen = { show: async () => {}, print: async () => {}, resized() {} }): void => { line = new TerminalConnection("/v1/panes/p/terminal", screen, { columns: 80, rows: 24 }, 0, "alone", { hasAgent: () => agent, hides: () => hides, question: () => question }, left); lines.push(line); };
const there = async (): Promise<void> => { while (line.line().state !== "live" || !line.line().caught) await Bun.sleep(1); };
/** Each of these is a key, but `whole` ones are a line that is sent. */
const press = (keys: readonly string[], { secret = false, whole = false } = {}): void => { for (const key of keys) line.type(new TextEncoder().encode(key), secret, whole); };
/** The line is gone for so long, and this is pressed as it goes. */
const gap = async (ms: number, ...keys: string[]): Promise<void> => {
  up = false;
  sockets.at(-1)!.cut();
  press(keys);
  ahead += ms;
  up = true;
  window.dispatchEvent(new Event("online"));
  await there();
};
/** What is typed there, or is in a moment, and what is left to the person. */
const is = async (there: string, here: string | null = null): Promise<void> => {
  await Bun.sleep(0);
  for (const until = performance.now() + 500; performance.now() < until && (typed !== there || line.line().held !== here);) await Bun.sleep(5);
  expect([typed, line.line().held]).toEqual([there, here]);
};

it("knows of a console of Windows only as long as the PC that said so is there: another one may run behind the same address by then", async () => {
  expect(line.isConsole()).toBe(false);
  windows = true;
  await gap(1);
  expect(line.isConsole()).toBe(true);
  sockets.at(-1)!.cut();
  expect(line.isConsole()).toBe(false);
  windows = false;
  await gap(1);
  expect(line.isConsole()).toBe(false);
});

it("types what was pressed before the first screen as it is, and leaves an Enter of a gap to the person, with all that came after it", async () => {
  line.close();
  opens();
  press(["l", "s", "\r"]);
  expect(line.line().held).toBe("ls⏎");
  await there();
  await is("ls\r");
  await gap(2_000, "rm x", "\r", "ls");
  await is("ls\rrm x", "⏎ls");
  line.settle(true);
  await is("ls\rrm x\rls");
});

it("takes an Enter that is pressed again, or what is written on, for the one that waits, once that was seen", async () => {
  await gap(2_000, "ls", "\r");
  press(["\r"]);
  await is("ls", "⏎⏎");
  // pressed again and again
  for (let times = 0; times < 3; times += 1) { ahead += 600; press(["\r"]); }
  await is("ls\r\r");
  await gap(2_000, "cd", "\r");
  ahead += 1_500;
  press([" a"]);
  await is("ls\r\rcd a");
  // not a line that is sent, nor what goes on after one more line of a message
  await gap(2_000, "make", "\r");
  ahead += 1_500;
  press(["pwd"], { whole: true });
  press(["\r"]);
  await is("ls\r\rcd amake", "⏎pwd⏎");
  for (const [key, shown] of [["\x1b\r", "⇧⏎"], ["\n", "^J"]] as const) {
    line.settle(false);
    await gap(2_000, key);
    ahead += 1_500;
    press(["two"]);
    await is("ls\r\rcd amake", `${shown}two`);
  }
});

it("answers no question with a key that was pressed before it was seen, and the one that was there with it", async () => {
  question = "one";
  sockets.at(-1)!.prints("1. Yes 2. No");
  await gap(2_000, "1");
  await is("1");
  sockets.at(-1)!.prints("1. Yes 2. No");
  setTimeout(() => { question = "two"; }, 50);
  question = undefined;
  await gap(2_000, "1");
  // the list of the PC may come later than the screen
  await is("1");
  while (line.line().held === null) await Bun.sleep(10);
  await is("1", "1");
  line.settle(false);
  // nor on a picture that was left a moment ago
  line.close();
  opens(Date.now() - 3_000);
  press(["\r"]);
  await there();
  await is("1", "⏎");
});

it("leaves to the person what is long ago, and an answer that no screen shows", async () => {
  // whatever the list of the PC has to say of it, which may come later
  for (const said of [undefined, null]) {
    question = said;
    await gap(12_000, "ls");
    await is("", "ls");
    line.settle(false);
  }
  up = false;
  sockets.at(-1)!.cut();
  press(["pw"], { secret: true });
  up = true;
  window.dispatchEvent(new Event("online"));
  await there();
  await is("", "••");
  line.settle(false);
  // and what was meant for the line where a password is asked by now
  hides = true;
  await gap(2_000, "ls");
  await is("", "ls");
});

it("shows nothing of what may be a password that was typed blind, keeps none of it, and has it for that question alone", async () => {
  agent = false;
  hides = true;
  await gap(2_000, "pw", "\r");
  await is("", "••⏎");
  // `secret`: it is offered only while the screen asks for one
  expect(line.line().secret).toBe(true);
  line.settle(true);
  await is("pw\r");
  // also where that is long ago
  await gap(12_000, "pw");
  await is("pw\r", "••");
  expect(line.close()).toBe("");
});

it("keeps what was typed in its order, also what went past the rest and was lost with its line", async () => {
  question = "new";
  await gap(2_000, "one");
  await is("", "one");
  // nobody knows yet that this line is dead
  slow = [];
  press(["\x1b"]);
  slow = null;
  up = false;
  sockets.at(-1)!.cut();
  press(["two"]);
  expect(line.line().held).toBe("oneEsc two");
  ahead += 12_000;
  up = true;
  window.dispatchEvent(new Event("online"));
  await there();
  await is("", "oneEsc two");
  line.settle(true);
  await is("one\x1btwo");
});

it("takes the screen for the one of now only once all that was missed has come, also where a whole one is among it", async () => {
  agent = false;
  // what was asked for with the greeting is answered behind all of it
  goesOn = (socket) => {
    socket.shows("$ make");
    setTimeout(() => {
      hides = true;
      socket.prints("Password: ");
      for (const comes of slow!.splice(0)) comes();
      slow = null;
    }, 20);
  };
  slow = [];
  await gap(2_000, "ls");
  await is("", "••");
});

it("stops a program at once, and once, and with it what was typed ahead in a shell, but not what is written to an agent", async () => {
  await gap(12_000, "ls");
  press(["\x03", "\x1b"]);
  await is("\x03\x1b", "ls");
  // and an answer that no screen shows is for what asks for it now
  press(["pw"], { secret: true });
  await is("\x03\x1bpw", "ls");
  line.settle(false);
  typed = "";
  from -= 4;
  // so what was pressed in a gap, as soon as there is a line: before the screen, and an Enter and what follows that
  goesOn = (socket) => { socket.says({ type: "screen", columns: 80, rows: 24, yours: false }); };
  const back = gap(2_000, "go", "\r", "\x1b", "x", "\x1b");
  await is("\x1b");
  sockets.at(-1)!.says({ type: "shown" });
  await back;
  await is("\x1bgo", "⏎x");
  goesOn = null;
  line.settle(false);
  // and where the list says nothing, or tells of a question that nobody has seen
  question = undefined;
  await gap(2_000, "\x1b");
  await is("\x1bgo\x1b");
  question = "new";
  await gap(2_000, "y", "\x1b");
  await is("\x1bgo\x1b\x1b", "y");
  line.settle(false);
  // but for the line that the agent empties at a Ctrl+C
  question = null;
  await gap(2_000, "one", "\r", "two", "\x03", "three", "\r");
  await is("\x1bgo\x1b\x1b\x03one", "⏎three⏎");
  line.settle(false);
  // which it does not where the Enter of that line is held, as this one was lost on its way
  slow = [];
  await gap(2_000, "four", "\r");
  slow = null;
  await gap(12_000, "\x03");
  await is("\x1bgo\x1b\x1b\x03one", "four⏎^C");
  line.settle(false);
  typed = typed.replace("\x03one", "");
  from -= 4;
  [agent, question] = [false, null];
  await gap(2_000, "rm x", "\r", "\x03", "\x03", "ls");
  await is("\x1bgo\x1b\x1b\x03ls");
  // pressed again on a line that is dead, though nobody knows it yet, both would come at once
  slow = [];
  press(["\x03", "\x03"]);
  slow = null;
  await gap(2_000);
  await is("\x1bgo\x1b\x1b\x03ls\x03");
  // what was left to the person goes with it too, and Esc belongs to what is written there
  await gap(12_000, "rm x");
  await is("\x1bgo\x1b\x1b\x03ls\x03", "rm x");
  press(["\x03"]);
  // nor does it wait for the list of the PC
  question = undefined;
  await gap(2_000, "make");
  press(["\x03"]);
  question = null;
  await gap(2_000, "i", "\x1b", "u");
  await is("\x1bgo\x1b\x1b\x03ls\x03\x03\x03i\x1bu");
});

it("has an Enter come to an agent by itself, which would take it for one more line of a text it comes with", async () => {
  const at: number[] = [], comes = async (...parts: string[]): Promise<void> => {
    for (let n = 0, all = typed; n < parts.length; n++) {
      all += parts[n];
      await is(all);
      at.push(performance.now());
      // the agent writes it into its line, and somebody types on meanwhile
      if (n === 0) { sockets.at(-1)!.prints("> "); press(["!"]); }
    }
    expect(Math.min(...at.slice(1).map((one, n) => one - at[n]!))).toBeGreaterThan(100);
    at.length = 0;
  };
  // on a slow line all of it waits for the word of a PC that was quiet for long
  slow = [];
  ahead += 11_000;
  press(["go on"], { whole: true });
  press(["\r", "x"]);
  const waited = slow;
  slow = null;
  for (const one of waited) one();
  await comes("go on", "\r", "x!");
  // so has one after a single letter, also where the list of the PC tells only a moment later whether anything is asked there
  question = undefined;
  await gap(12_000, "y", "\r");
  line.settle(true);
  setTimeout(() => { question = null; }, 200);
  await comes("y", "\r", "!");
  await gap(12_000, "yes", "\r");
  await is(typed, "yes⏎");
  // the list of the PC tells of it after the screen, and they have seen it
  question = "new";
  line.settle(true);
  await comes("yes", "\r", "!");
  // but where one key answers that, the next one may be there by then
  await gap(12_000, "1", "\r");
  line.settle(true);
  await Bun.sleep(1);
  expect(typed).toBe("go on\rx!y\r!yes\r!1\r");
  // a shell reads one after the other, and so does what asks for a password
  for (const asks of [false, true]) {
    [agent, hides, question] = [asks, asks, null];
    await gap(12_000, "ls", "\r");
    line.settle(true);
    await Bun.sleep(1);
  }
  expect(typed).toBe("go on\rx!y\r!yes\r!1\rls\rls\r");
});

it("leaves to the person again what still goes to an agent, one line after the other, once they stop it or the machine has slept", async () => {
  await gap(12_000, "one", "\r", "two", "\r");
  line.settle(true);
  await is("one");
  press(["\x1b"]);
  await is("one\x1b", "⏎two⏎");
  line.settle(true);
  await is("one\x1b\r");
  ahead += 60_000;
  question = "new";
  await is("one\x1b\r", "two⏎");
  line.settle(true);
  await is("one\x1b\rtwo");
  await is("one\x1b\rtwo\r");
});

it("asks a PC that was quiet for long before anything goes to it: what was typed on the screen of now goes in whole", async () => {
  const quiet = async (keys: string[], meanwhile = "", secret = false): Promise<void> => {
    slow = [];
    ahead += 11_000;
    press(keys, { secret });
    await is(typed);
    if (meanwhile) sockets.at(-1)!.prints(meanwhile);
    const waited = slow;
    slow = null;
    for (const comes of waited) comes();
    await there();
  };
  await quiet(["ls", "\r"]);
  await is("ls\r");
  await quiet(["pw"], "", true);
  await is("ls\rpw");
  // pressed again as nothing seems to happen
  await quiet(["\x03", "\x03"]);
  await is("ls\rpw\x03");
  await quiet(["y", "\r"], "Overwrite? [Y/n] ");
  await is("ls\rpw\x03y", "⏎");
  line.settle(false);
  question = "one";
  await quiet(["1"], "1. Yes 2. No");
  await is("ls\rpw\x03y", "1");
  // the same where it is said that it is to be typed
  await gap(2_000);
  question = "two";
  slow = [];
  ahead += 11_000;
  line.settle(true);
  sockets.at(-1)!.prints("1. Yes 2. No");
  const waited = slow;
  slow = null;
  for (const comes of waited) comes();
  await there();
  await is("ls\rpw\x03y", "1");
});

it("begins anew where the machine slept, which a key finds out, or what was on its way as it fell asleep", async () => {
  for (const finds of [() => press(["x"]), () => sockets.at(-1)!.prints("from before")]) {
    const had = sockets.length;
    ahead += 60_000;
    finds();
    expect([sockets.length, line.line().state]).toEqual([had + 1, "lost"]);
    await there();
  }
  await is("x");
});

it("gives what is not typed as a text to write on, in a shell only up to an Enter", async () => {
  up = false;
  sockets.at(-1)!.cut();
  press(["one", "\r", "tow", "\x7f", "\x7f", "wo"]);
  expect(line.close()).toBe("one\ntwo");
  up = true;
  opens();
  agent = false;
  press(["sudo make", "\r", "pw"]);
  expect(line.close()).toBe("sudo make");
});


it("tells after it was closed what had gone out and never arrived, as the line was dead already, and nothing of what did", async () => {
  const told: (string | null)[] = [], closes = (): string => line.close((text) => { told.push(text); });
  slow = [];
  press(["r", "m", " ", "o", "l", "d"]);
  // nobody knows yet: it is no text to write on, and nothing is said of it
  expect([closes(), told]).toEqual(["", []]);
  // the PC says of a part that it is there, and then the line ends
  for (const comes of slow.splice(0, 3)) comes();
  sockets.at(-1)!.cut();
  expect(told.splice(0)).toEqual(["old"]);

  slow = null;
  opens();
  await there();
  slow = [];
  press(["l", "s"]);
  closes();
  for (const comes of slow.splice(0)) comes();
  sockets.at(-1)!.cut();
  expect(told).toEqual([]);
});

it("tells of what went into a dead line of a shell that something did, and keeps nothing that may be a password", async () => {
  agent = false;
  const told: (string | null)[] = [], ends = async (before: readonly string[], shows: readonly string[], keys: readonly string[], secret = false): Promise<void> => {
    slow = null;
    opens();
    await there();
    press(before);
    await Bun.sleep(1);
    for (const part of shows) sockets.at(-1)!.prints(part);
    slow = [];
    press(keys, { secret });
    expect(line.close((text) => { told.push(text); })).toBe("");
    sockets.at(-1)!.cut();
  };
  await ends([], [], ["make"]);
  // that some of it is not kept is told as well, but of an Enter alone nothing is
  await ends([], [], ["sudo make\rhunter2"]);
  await ends([], [], ["make\r"]);
  expect(told.splice(0)).toEqual(["make", "sudo make", null, "make"]);
  // what was begun may ask for one by then, whatever shows
  for (const shows of [[], ["\r\n"], ["make\r\n"], ["\r\n$ "]]) await ends(["sudo make", "\r"], shows, ["hunter2"]);
  // Ctrl+Enter, as a console of Windows has it
  await ends(["sudo make", "\x1b[13;28;10;1;8;1_\x1b[13;28;10;0;8;1_"], [], ["hunter2"]);
  await ends([], [], ["hunter2"], true);
  hides = true;
  await ends([], [], ["hunter2"]);
  expect(told.splice(0)).toEqual([null, null, null, null, null, null, null]);

  // and once the loss was noticed
  [slow, hides] = [null, false];
  opens();
  await there();
  press(["sudo make", "\r"]);
  await Bun.sleep(1);
  slow = [];
  press(["hunter2"]);
  up = false;
  sockets.at(-1)!.cut();
  expect([line.close((text) => { told.push(text); }), told.splice(0)]).toEqual(["", [null]]);

  // nor is it a text to write on where the line was greeted anew, before its screen is there or as it is lost once more
  for (const isLost of [false, true]) {
    [slow, up] = [null, true];
    opens();
    await there();
    press(["sudo make", "\r"]);
    await Bun.sleep(1);
    slow = [];
    press(["hunter2"]);
    // it has not come, and nothing is answered yet on the new line either
    slow = [];
    goesOn = () => {};
    sockets.at(-1)!.cut();
    while (line.line().state !== "live") await Bun.sleep(1);
    if (isLost) { up = false; sockets.at(-1)!.cut(); }
    expect([line.close((text) => { told.push(text); }), told.splice(0)]).toEqual(["", [null]]);
    goesOn = null;
  }

  // nor where it goes out once more and an agent is there by then
  [slow, up] = [null, true];
  opens();
  await there();
  press(["claude", "\r"]);
  await Bun.sleep(1);
  slow = [];
  press(["hunter2"]);
  agent = true;
  slow = [];
  sockets.at(-1)!.cut();
  await there();
  await Bun.sleep(5);
  expect([line.close((text) => { told.push(text); }), told]).toEqual(["", []]);
  sockets.at(-1)!.cut();
  expect(told.splice(0)).toEqual([null]);
  agent = false;

  // nor where the PC was quiet for so long that nothing goes out, and nobody has said that the line is gone
  [slow, up] = [null, true];
  opens();
  await there();
  press(["sudo make", "\r"]);
  await Bun.sleep(1);
  slow = [];
  ahead += 11_000;
  press(["hunter2"]);
  expect([line.line().state, line.close((text) => { told.push(text); }), told.splice(0)]).toEqual(["live", "", [null]]);
  // where nothing was entered before nothing can ask for one
  [slow, up] = [null, true];
  opens();
  await there();
  slow = [];
  ahead += 11_000;
  press(["git st"]);
  expect([line.line().state, line.close((text) => { told.push(text); }), told.splice(0)]).toEqual(["live", "git st", []]);

  // and what is shown of it over the terminal, where a line that came back leaves it to the person, are dots
  [slow, up] = [null, true];
  opens();
  await there();
  press(["sudo make", "\r"]);
  await Bun.sleep(1);
  slow = [];
  press(["hunter2"]);
  slow = null;
  await gap(30_000);
  await there();
  expect(JSON.stringify(line.line())).not.toContain("hunter2");
  line.close();

  // an agent that comes there meanwhile makes no message of it
  [slow, up] = [null, true];
  opens();
  await there();
  press(["claude", "\r"]);
  await Bun.sleep(1);
  slow = [];
  press(["hunter2"]);
  agent = true;
  line.close((text) => { told.push(text); });
  sockets.at(-1)!.cut();
  expect(told.splice(0)).toEqual([null]);
  agent = false;

  // what went out before the loss was noticed may have arrived, with what was written on since
  slow = null;
  opens();
  await there();
  slow = [];
  press(["ls"]);
  up = false;
  sockets.at(-1)!.cut();
  press([" -a"]);
  expect([line.close((text) => { told.push(text); }), told.splice(0)]).toEqual(["", ["ls -a"]]);

  // a shell that somebody ended lost no line, whether that is known before it is left or after
  for (const isKnown of [true, false]) {
    [slow, up] = [null, true];
    opens();
    await there();
    press(["ls", "\r"]);
    await Bun.sleep(1);
    slow = [];
    press(["exit", "\r"]);
    if (isKnown) sockets.at(-1)!.says({ type: "end", why: "exited" });
    line.close((text) => { told.push(text); });
    if (!isKnown) sockets.at(-1)!.says({ type: "end", why: "exited" });
    sockets.at(-1)!.cut();
    expect(told).toEqual([]);
  }
});

it("dropping the whole line held for an unknown question leaves no confirmation wait", async () => {
  question = undefined;
  await gap(2_000, "ls", "\r");
  for (const end = performance.now() + 4_000; !line.line().confirming && performance.now() < end;) await Bun.sleep(10);
  expect(line.line().confirming).toBe(true);
  ahead += 6_000;
  await is("", "ls⏎");
  line.settle(false);
  expect([typed, line.line().confirming, line.line().held]).toEqual(["", false, null]);
}, 10_000);

it("a burst with continuing receipts never says it is waiting, but a repeated count does not hide a stall", () => {
  jest.useFakeTimers();
  try {
    slow = [];
    press(["a"]);
    for (let i = 0; i < 20; i++) {
      jest.advanceTimersByTime(100);
      press(["b"]);
      slow.shift()!();
      expect(line.line().confirming).toBe(false);
    }
    // a PC that is busy counts each of them late, one after the other
    for (let i = 0; i < 8; i++) {
      press(["c"]);
      jest.advanceTimersByTime(1_500);
      expect(line.line().confirming).toBe(false);
      while (slow.length) slow.shift()!();
    }
    press(["d"]);
    jest.advanceTimersByTime(2_900);
    expect(line.line().confirming).toBe(false);
    sockets.at(-1)!.says({ type: "typed", bytes: typed.length });
    jest.advanceTimersByTime(100);
    expect(line.line().confirming).toBe(true);
    slow.shift()!();
    expect(line.line().confirming).toBe(false);
  } finally { jest.useRealTimers(); }
});

it("shows a wait for the PC list before offering an Enter after a gap", async () => {
  question = undefined;
  await gap(2_000, "ls", "\r");
  for (const end = performance.now() + 4_000; !line.line().confirming && performance.now() < end;) await Bun.sleep(10);
  expect([line.line().confirming, line.line().held, typed]).toEqual([true, null, ""]);
  question = null;
  await is("ls", "⏎");
  expect(line.line().confirming).toBe(false);
}, 10_000);

it("a terminal taken while input is unconfirmed no longer says it is waiting", () => {
  jest.useFakeTimers();
  try {
    slow = [];
    press(["x"]);
    jest.advanceTimersByTime(3_000);
    expect(line.line().confirming).toBe(true);
    sockets.at(-1)!.says({ type: "end", why: "taken" });
    expect([line.line().state, line.line().confirming]).toEqual(["taken", false]);
  } finally { jest.useRealTimers(); }
});

/** Somebody comes back to the page after so long. */
const returns = (ms: number): void => {
  const page = document as unknown as { hidden: boolean };
  page.hidden = true;
  document.dispatchEvent(new Event("visibilitychange"));
  ahead += ms;
  page.hidden = false;
  document.dispatchEvent(new Event("visibilitychange"));
};

it("reconnects on a quick return if the socket is already closing", async () => {
  const first = sockets[0]!;
  returns(500);
  expect(sockets).toHaveLength(1);
  first.readyState = Socket.CLOSING;
  returns(500);
  expect(sockets).toHaveLength(2);
  first.cut();
  await there();
  press(["a"]);
  await is("a");
});

it("asks the line first that somebody comes back to, and keeps one that answers", async () => {
  slow = [];
  returns(60_000);
  press(["ls", "\r"]);
  // nothing goes to it before it has said a word, and nothing is said of it
  expect([line.line().state, line.line().held, typed, sockets.length]).toEqual(["live", null, "", 1]);
  await Bun.sleep(300);
  while (slow.length) slow.shift()!();
  slow = null;
  await is("ls\r", null);
  await Bun.sleep(900);
  expect([sockets.length, line.line().state]).toEqual([1, "live"]);
});

/** A line that is open and never says a word; what is sent over it is written down. */
class Silent extends Socket {
  readonly sent: (string | Uint8Array)[] = [];
  override says(): void { /* never */ }
  override send(said: string | Uint8Array): void { this.sent.push(said); }
}
const silent = (): void => { Object.assign(globalThis, { WebSocket: Silent }); };

it("opens a new line where the one that somebody comes back to says nothing, and does not say that one was lost", async () => {
  const states = new Set<string>(), dead: (string | Uint8Array)[] = [];
  line.subscribe(() => states.add(line.line().state));
  sockets[0]!.send = (said) => { dead.push(said); };
  returns(60_000);
  press(["l", "\r"]);
  // an Enter waits for whoever has seen the screen of now, as after any new line
  while (sockets.length < 2) await Bun.sleep(5);
  await is("l", "⏎");
  expect([sockets.length, [...states], dead.filter((said) => typeof said !== "string")]).toEqual([2, ["live"], []]);
}, 10_000);

it("says that the line is lost where the new one is silent too, and types nothing into either meanwhile", async () => {
  const dead: (string | Uint8Array)[] = [];
  sockets[0]!.send = (said) => { dead.push(said); };
  silent();
  returns(60_000);
  const from = performance.now();
  press(["\x03", "l", "s"]);
  expect(line.line().held).toBe(null);
  while (line.line().state === "live") await Bun.sleep(5);
  // and what was typed is seen then
  expect([line.line().state, line.line().held, Math.round((performance.now() - from) / 1_000), sockets.length]).toEqual(["lost", "^Cls", 3, 2]);
  expect([...dead, ...(sockets[1] as Silent).sent].filter((said) => typeof said !== "string")).toEqual([]);
}, 10_000);

it("shows what was typed on a line that somebody comes back to where no new one can be opened", async () => {
  sockets[0]!.send = () => {};
  returns(60_000);
  press(["l", "s"]);
  up = false;
  while (line.line().state === "live") await Bun.sleep(5);
  expect([line.line().state, line.line().held, typed]).toEqual(["lost", "ls", ""]);
}, 10_000);

it("shows what was typed on a line that somebody comes back to as the network is back before that has answered", () => {
  sockets[0]!.send = () => {};
  returns(60_000);
  press(["l", "s"]);
  expect(line.line().held).toBe(null);
  silent();
  window.dispatchEvent(new Event("online"));
  expect([line.line().state, line.line().held, typed]).toEqual(["lost", "ls", ""]);
});

it("shows what may be a password in dots where the line that somebody comes back to is lost", async () => {
  agent = false;
  press(["sudo make", "\r"]);
  await is("sudo make\r", null);
  sockets[0]!.send = () => {};
  returns(60_000);
  press(["pw"]);
  silent();
  window.dispatchEvent(new Event("online"));
  expect([line.line().state, line.line().held, typed]).toEqual(["lost", "••", "sudo make\r"]);
});

it("gives back once what was typed on a line that somebody comes back to and leaves again, at each moment of it", async () => {
  for (const many of [1, 2]) {
    slow = null;
    opens();
    await there();
    const from = sockets.length;
    sockets.at(-1)!.send = () => {};
    silent();
    returns(60_000);
    press(["l", "s"]);
    while (sockets.length < from + many - 1) await Bun.sleep(5);
    press([" ", "-", "a"]);
    const told: (string | null)[] = [];
    expect([line.close((text) => { told.push(text); }), told]).toEqual(["ls -a", []]);
    Object.assign(globalThis, { WebSocket: Socket });
  }
}, 10_000);

it("tells nothing of what had arrived before a silent line was left, once the new one says so", async () => {
  for (const arrived of [true, false]) {
    slow = null;
    opens();
    await there();
    const first = sockets.at(-1)!, had = typed;
    // it went out, and no word comes back
    first.send = () => {};
    press(["l", "s"]);
    if (arrived) typed += "ls";
    // the new one says its first word only after the pane was left
    const waiting: (() => void)[] = [];
    Object.assign(globalThis, { WebSocket: class extends Socket { override says(word: TerminalWord): void { waiting.push(() => { super.says(word); }); } } });
    returns(60_000);
    const now = sockets.length;
    while (sockets.length === now) await Bun.sleep(5);
    const told: (string | null)[] = [];
    expect(line.close((text) => { told.push(text); })).toBe("");
    while (waiting.length === 0) await Bun.sleep(1);
    waiting.shift()!();
    Object.assign(globalThis, { WebSocket: Socket });
    expect([typed.slice(had.length), told]).toEqual(arrived ? ["ls", []] : ["", ["ls"]]);
  }
}, 10_000);

it("delivers a snapshot once and appends live PTY bytes without decoding split UTF-8 or escape sequences", async () => {
  line.close();
  const snapshots: number[][] = [], appended: number[][] = [];
  opens(undefined, {
    show: async (_grid, _whose, bytes) => { snapshots.push([...bytes]); },
    print: async bytes => { appended.push([...bytes]); },
    resized() {},
  });
  await there();
  const socket = sockets.at(-1)!;
  const parts = [[0xe2], [0x82, 0xac, 0x1b], [0x5b, 0x4b, 0]];
  for (const bytes of parts) socket.onmessage!({ data: Uint8Array.from(bytes).buffer });
  expect(snapshots).toEqual([[36, 32]]);
  expect(appended).toEqual(parts);
});

it("refuses keystrokes and queued Enter in observe mode and after the pane ends", () => {
  const socket = sockets.at(-1)!;
  const refused = () => {
    for (const byte of [65, 13, 3]) expect(line.type(Uint8Array.of(byte), false)).toBe(false);
    expect(line.line().held).toBeNull();
  };
  socket.says({ type: "here", mark: "one", typed: null, goes_on: false, types: false });
  expect(line.line().types).toBe(false);
  refused();
  for (const why of ["exited", "gone", "taken"] as const) {
    socket.says({ type: "here", mark: "one", typed: null, goes_on: false, types: true });
    expect(line.line().types).toBe(true);
    socket.says({ type: "end", why });
    expect(line.line().state).toBe(why);
    refused();
  }
});
