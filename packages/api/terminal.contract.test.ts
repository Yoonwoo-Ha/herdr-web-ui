import { expect, it } from "bun:test";
import { chmodSync, copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Find, Lines } from "../wire/old-lines.ts";
import { ask } from "./ask.ts";
import { attaching, sizeOf } from "./herdr-holds.ts";
import { HERDR, LIVE, type Live, until } from "./live.fixture.ts";
import { type Grid, same, type Terminal } from "./terminal.ts";

/** Prints 90 lines and, in these modes, `ready`; then shows every byte it is typed. */
const program = (modes: string): string[] =>
  ["sh", "-c", `stty raw -echo; i=0; while [ $i -lt 90 ]; do printf 'old %s\\r\\n' $i; i=$((i+1)); done; printf '${modes}\\033[?2004h\\033[2J\\033[Hready \\033[2mgrey\\033[0m\\r\\n'; exec cat -v`];
const ready = (screen: string): boolean => screen.startsWith("ready ") && screen.includes("grey");

/** What somebody who looks at it sees: the size and the text of the last whole screen, with what was printed since. */
function look(terminal: Terminal) {
  const seen = { size: "", text: "", whole: false, end: undefined as string | undefined };
  const mine = terminal.look({
    screen: ({ columns, rows }) => Object.assign(seen, { size: `${rows} ${columns}`, text: "", whole: false }),
    print: (bytes) => {
      seen.text += Buffer.from(bytes).toString("latin1");
      mine.read(bytes.length);
    },
    shown: () => { seen.whole = true; },
    end: (why) => { seen.end = why ?? "lost"; },
  }, 0);
  /** herdr goes over blank cells instead of printing them. */
  return { seen, shows: (text: string) => until(() => Bun.stripANSI(seen.text).replace(/\s/g, ""), (shown) => seen.whole && shown.includes(text.replace(/\s/g, ""))) };
}

// herdr-core is there with OVIS_TEST_HC_BIN
for (const { name, here, start } of LIVE) {
  it.skipIf(!here)(`${name}: reads the screen with its colours, and types a paste and keys as the program reads them`, async () => {
    await using live = await start();
    const { runtime, root, socket } = live;
    const pane = await live.open(root, program("\\033[?1h"));
    const shown = await until(() => runtime.screen(pane), ready);
    expect(shown.replaceAll("\x1b[0m", "")).toStartWith("ready \x1b[2mgrey");

    await runtime.type(pane, { text: "one\ntwo\x1b[201~\x03" });
    for (const key of ["down", "space", "s", "esc", "enter"]) await runtime.type(pane, { key });
    const typed = "^[[200~one^Mtwo[201~^[[201~^[OB s^[^M";
    await until(() => runtime.screen(pane), (screen) => screen.includes(typed));

    if (runtime.kind === "herdr") {
      await ask(socket, "pane.scroll", { pane_id: pane, offset_from_bottom: 20 });
      expect(Bun.stripANSI(await runtime.screen(pane))).toContain(typed);
    }
    expect(await runtime.history(pane, 200)).toContain(typed);
    expect((await runtime.history(pane, 1)).split("\n")).toHaveLength(1);
    const running = await until(() => runtime.running(pane), ({ processes }) => processes[0]?.argv[0] === "cat");
    expect(running).toEqual({ folder: root, session: null, processes: [{ pid: expect.any(Number), argv: ["cat", "-v"] }] });
  }, 60_000);

  it.skipIf(!here)(`${name}: gives a program its keys in kitty's way where it asks for that, and leaves one on the alternate screen alone`, async () => {
    await using live = await start();
    const { runtime, root, socket } = live;
    const keys = ["esc", "enter", "shift+tab", "ctrl+u", "alt+enter", "alt+up", "ctrl+end"];
    for (const [modes, typed] of [["\\033[=1;1u", "^[[27u^M^[[9;2u^[[117;5u^[[13;3u^[[1;3A^[[1;5F"], ["\\033[?1049h\\033[?1000h\\033[?1006h", "^[^M^[[Z^U^[^M^[[1;3A^[[1;5F"]] as const) {
      const pane = await live.open(root, program(modes));
      await until(() => runtime.screen(pane), ready);
      // where it reads a wheel, asking for more than its screen must not turn it; herdr would, for an idle agent
      if (runtime.kind === "herdr") await ask(socket, "pane.report_agent", { pane_id: pane, source: "test", agent: "claude", state: "idle" });
      if (modes.includes("1049")) expect((await runtime.history(pane, 200)).trim()).toBe("ready grey");
      for (const key of keys) await runtime.type(pane, { key });
      await until(() => runtime.screen(pane), (screen) => Bun.stripANSI(screen).trim() === `ready grey\n${typed}`);
      // what it says beforehand of a key that somebody has chosen holds. herdr-core has some only for a program that asked for kitty's way
      const known: string[] = [];
      for (const key of ["alt+enter", "ctrl+enter", "ctrl+q", "ctrl+j", "tab", "f5", "pageup", "ctrl+delete", "home", "super+k", "bogus", ""]) if (await runtime.knows!(pane, key)) { known.push(key); await runtime.type(pane, { key }); }
      expect(known).toEqual(["alt+enter", ...runtime.kind === "herdr" || modes.includes("[=") ? ["ctrl+enter"] : [], "ctrl+q", "ctrl+j", "tab", ...runtime.kind === "herdr" ? ["f5"] : []]);
    }
  }, 60_000);

  it.skipIf(!here)(`${name}: opens a terminal in the size it has, gives it another one, and leaves it as it was`, async () => {
    await using live = await start();
    const pane = await live.open(live.root, ["sh"]);
    const terminal = await live.runtime.open(pane, null, false);
    const one = look(terminal);
    const own = await until(() => one.seen.whole && one.seen.size);
    const type = (text: string) => terminal.type(Buffer.from(text));
    const measure = async (size: string) => { await type("stty size\r"); await one.shows(size); };
    await measure(own as string);

    terminal.size({ columns: 57, rows: 13 });
    await until(() => one.seen.whole && one.seen.size === "13 57");
    await type("clear\r");
    await measure("13 57");
    // who comes now sees the same
    await look(terminal).shows("13 57");

    // what was typed goes through, also when it is let go of at once
    await Promise.all([type("echo la''st\r"), terminal.leave()]);
    const again = await live.runtime.open(pane, null, false);
    const two = look(again);
    await two.shows("last");
    if (live.runtime.kind === "herdr") expect(await until(() => two.seen.whole && two.seen.size)).toBe(own as string);
    await again.type(Buffer.from("exit\r"));
    await until(() => two.seen.end);
    await again.leave();
  }, 30_000);
}

const [herdr, core] = LIVE;
it.skipIf(!core.here || process.platform !== "linux" || process.getuid?.() === 0)("herdr-core: what a program is that hides itself, as Codex does, and where it was started", async () => {
  await using live = await core.start();
  const { runtime, root } = live, pane = await live.open(root, ["bash", "--norc", "-i"]), shop = join(root, "shop");
  mkdirSync(shop);
  copyFileSync(Bun.which("sh")!, join(shop, "hides"));
  chmodSync(join(shop, "hides"), 0o111);
  await until(() => runtime.screen(pane), (screen) => screen.trim() !== "");
  const works = "printf '\\033]7501;state=working:app=codex\\007'; sleep 30; true";
  await runtime.type(pane, { command: `cd shop && ./hides -c "${works}"` });
  expect(await until(() => runtime.running(pane), ({ processes }) => processes[0]?.argv[0] === "./hides")).toEqual({ folder: shop, session: null, processes: [{ pid: expect.any(Number), argv: ["./hides", "-c", works] }] });
  expect((await until(() => runtime.read(), ({ panes }) => panes[0]?.status === "working")).panes[0]).toMatchObject({ agent: { id: "codex" }, folder: shop });
}, 30_000);

it.skipIf(!herdr.here)("herdr 1 has a pane's own size back, however soon who wanted another one leaves", async () => {
  await using live = await herdr.start();
  const left = new Map<number, Grid>();
  // its first screen comes after about 250 ms
  for (const ms of [20, 30, 40, 50, 70, 90]) {
    const pane = await live.open(live.root, ["cat"]), { processes: [cat] } = await until(() => live.runtime.running(pane), ({ processes }) => processes[0]?.argv[0] === "cat");
    left.set(cat!.pid, await sizeOf(cat!.pid));
    const phone = await live.runtime.open(pane, { columns: 57, rows: 13 }, false);
    await Bun.sleep(ms);
    await phone.leave();
  }
  // a size that is still on its way would be there by then
  await Bun.sleep(700);
  for (const [pid, own] of left) expect(await sizeOf(pid)).toEqual(own);
}, 30_000);

it.skipIf(!herdr.here)("herdr 1 has the place of a pane filled again that somebody left smaller, and takes nothing from one that has more", async () => {
  await using live = await herdr.start();
  const cat = async (pane: string): Promise<number> => (await until(() => live.runtime.running(pane), ({ processes }) => processes[0]?.argv[0] === "cat")).processes[0]!.pid;
  const alone = await live.open(live.root, ["cat"]), beside = (await live.runtime.change({ do: "split", pane: await live.open(live.root, ["sh"]), to: "right" }))!;
  await ask(live.socket, "pane.send_text", { pane_id: beside, text: "exec cat\r" });
  for (const [pane, place] of [[alone, { columns: 119, rows: 40 }], [beside, { columns: 57, rows: 38 }]] as const) {
    const pid = await cat(pane), { pane: { terminal_id } } = await ask(live.socket, "pane.get", { pane_id: pane }) as { pane: { terminal_id: string } };
    // gone without a word, as today's screens go, and an Ovis that is ended while somebody looks
    const other = async (left: Grid): Promise<() => Promise<unknown>> => {
      const hold = attaching([HERDR!], live.socket, terminal_id, () => sizeOf(pid))(left, false, () => {});
      await until(() => sizeOf(pid), (size) => same(size, left));
      return () => { hold.kill(); return hold.over; };
    };
    for (const [left, then] of [[{ columns: 45, rows: 13 }, place], [{ columns: 45, rows: 60 }, { ...place, rows: 60 }], [{ columns: 160, rows: 50 }, { columns: 160, rows: 50 }]] as const) for (const wanted of [null, { columns: 50, rows: 20 }]) {
      await (await other(left))();
      const one = await live.runtime.open(pane, wanted, false);
      await until(() => sizeOf(pid), (size) => same(size, wanted ?? then));
      await one.leave();
      await until(() => sizeOf(pid), (size) => same(size, then));
    }
    // also where that one goes only while somebody looks on here
    const goes = await other({ columns: 45, rows: 13 }), one = await live.runtime.open(pane, null, false), looksOn = Promise.withResolvers<void>();
    one.look({ screen: (_, theirs) => { if (theirs) looksOn.resolve(); }, print() {}, shown() {}, end() {} }, 0);
    await looksOn.promise;
    await goes();
    await until(() => sizeOf(pid), (size) => same(size, place));
    await one.leave();
  }
}, 60_000);

/** `prints` runs in a pane, and what is found there is read from the screen herdr then shows. */
async function finds(live: Live, prints: string, then: string) {
  const pane = await live.open(live.root, ["sh", "-c", `stty size > size; ${prints}`]);
  await until(() => live.runtime.history(pane, 1_000), (lines) => lines.includes(then));
  const columns = Number((await Bun.file(join(live.root, "size")).text()).split(" ")[1]);
  return Object.assign(async (text: string | null, to: Find["to"] = "up", from: Find["from"] = null, wide = columns) => {
    const { at, total, behind } = await live.runtime.find!(pane, { text, to, from, columns: wide });
    const { read } = await ask(live.socket, "pane.read", { pane_id: pane, source: "visible", format: "text" }) as { read: { text: string } };
    const rows = read.text.split("\n");
    let there = at ? rows[at.start.row] ?? "" : null;
    for (let col = 0; there && col < at!.start.col; there = there.slice(1)) col += Bun.stringWidth(there[0]!);
    return { number: at?.number, total, behind, at, there, rows: rows.length };
  }, { pane });
}

// the shell shows what is typed into it too, where the word is not whole
it.skipIf(!herdr.here)("herdr 1 finds a text in all lines of a pane, the newest first, and brings it into view", async () => {
  await using live = await herdr.start();
  const find = await finds(live, "printf 'Harb%s one\\n' our; seq 1 300; printf '%0400d harb%s two\\n' 0 our; seq 301 390; printf 'harb%s three' our; exec cat", "harbour three");
  const newest = await find("harbour");
  expect(newest).toMatchObject({ number: 3, total: 3, behind: 0, there: "harbour three" });
  // in a line that takes several rows, and with some above it in view, where something may lie over the first ones
  const second = await find("harbour", "up", newest.at);
  expect(second).toMatchObject({ number: 2, there: "harbour two" });
  expect(second.behind).toBeGreaterThan(50);
  expect(second.at!.start.row).toBeGreaterThan(5);
  const oldest = await find("harbour", "up", second.at);
  expect(oldest).toMatchObject({ number: 1, there: "Harbour one" });
  expect((await find("harbour", "down", oldest.at)).number).toBe(2);
  // on from the oldest, and from what shows
  expect((await find("harbour", "up", oldest.at)).number).toBe(3);
  await find("one");
  expect((await find("harbour", "down")).number).toBe(1);
  // one of several rows is all in view, and one that stands elsewhere than its asker thinks is none
  const long = await find("0".repeat(400));
  expect(long.at!.start.row).toBeGreaterThanOrEqual(0);
  expect(long.at!.end.row).toBeLessThan(long.rows);
  expect(await find("harbour two", "up", null, 90).then(() => "found", () => "refused")).toBe("refused");
  expect((await find("nowhere")).behind).toBe(long.behind);
  // a capital asks for a capital
  expect(await find("Harbour")).toMatchObject({ number: 1, total: 1 });
  // what is nowhere moves nothing
  const { behind } = await find("two");
  expect(await find("nowhere")).toMatchObject({ total: 0, at: null, behind });
  expect((await find(null)).behind).toBe(0);
  // one of more rows than there are shows its beginning
  const small = await live.runtime.open(find.pane, { columns: 30, rows: 8 }, false), sizes: string[] = [];
  small.look({ screen: ({ columns, rows }) => sizes.push(`${columns}x${rows}`), print: () => {}, shown: () => {}, end: () => {} }, 0);
  await until(() => sizes.at(-1), (size) => size === "30x8");
  expect(await until(() => find("0".repeat(400), "up", null, 30).catch(() => null), Boolean)).toMatchObject({ at: { start: { row: 0 } } });
  await small.leave();
}, 30_000);

it.skipIf(!herdr.here)("herdr 1 gives the text of a mark that is longer than the screen, and shows the lines it goes over", async () => {
  await using live = await herdr.start();
  const pane = await live.open(live.root, ["sh", "-c", "seq 1 200; printf '%0300d' 7; exec cat"]), lines = (asked: Lines) => live.runtime.lines!(pane, asked);
  await until(() => live.runtime.history(pane, 1_000), (lines) => lines.includes("007"));
  expect((await lines({})).behind).toBe(0);
  const textOf = async (from: number, to: number, col: number): Promise<string | undefined> => (await lines({ read: { start: { row: from, col: 0 }, end: { row: to, col } } })).text;
  // what the shell was given stands above it, and its prompt may come only then
  const first = (await textOf(0, 5, 1))!.split("\n").findIndex((line) => /^(?:\W )?1$/.test(line));
  await lines({ by: -60 });
  const { behind, above } = await lines({ by: -30 });
  expect(behind).toBe(90);
  expect(above).toBeGreaterThan(100);
  const { read } = await ask(live.socket, "pane.read", { pane_id: pane, source: "visible", format: "text" }) as { read: { text: string } };
  expect(read.text.split("\n")[0]).toBe(String(above - 90 - first + 1));
  // both ends are in it, and what is broken only for the screen is one line
  expect(await textOf(first + 8, first + 10, 1)).toBe("9\n10\n11");
  expect(await textOf(first + 199, first + 201, 3)).toMatch(/^200\n0+$/);
  expect([(await lines({ by: 1_000 })).behind, (await lines({ by: -10_000 })).behind]).toEqual([0, above]);
}, 30_000);

it.skipIf(!herdr.here)("herdr 1 goes up from where it is by now, though the program pushes all lines up meanwhile", async () => {
  await using live = await herdr.start();
  const pane = await live.open(live.root, ["sh", "-c", "seq 1 300; while :; do echo line; sleep 0.05; done"]), lines = (asked: Lines) => live.runtime.lines!(pane, asked);
  await until(async () => (await lines({})).above, (above) => above > 200);
  const top = async (by?: number): Promise<number> => { const { above, behind } = await lines({ by }); return above - behind; }, began = await top(-3);
  for (let i = 0; i < 20; i++) { await Bun.sleep(100); await top(-3); }
  // what is printed between looking and going is lost, and what was printed before is not
  expect(began - await top()).toBeGreaterThan(40);
  expect(began - await top()).toBeLessThanOrEqual(60);
}, 30_000);

it.skipIf(!herdr.here)("herdr 1 finds a text behind wide letters, and while the program goes on printing", async () => {
  await using live = await herdr.start();
  const find = await finds(live, "yes '가나다라마바사 아자차카타파하' | head -60 | tr '\\n' ' '; echo '오래된 항구'; while :; do echo line; sleep 0.01; done", "line\n".repeat(60));
  for (let i = 0; i < 10; i++) expect(await find("항구")).toMatchObject({ number: 2, total: 2, there: "항구" });
}, 30_000);
