import { expect, it, setSystemTime, spyOn } from "bun:test";
import { mkdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { agentOf } from "../../../packages/agents/index.ts";
import { piRecords } from "../../../packages/agents/pi/records.ts";
import { Chats, nameOf } from "../../../packages/api/chats.ts";
import { Questions } from "../../../packages/api/questions.ts";
import { Receipts } from "../../../packages/api/receipts.ts";
import type { Input, Runtime } from "../../../packages/api/runtime.ts";
import { Talk } from "../../../packages/api/talk.ts";
import { Turns } from "../../../packages/api/turns.ts";
import { withTempDir } from "../../../packages/protocol/fs-test-helpers.ts";
import * as homes from "../agents/codex/codex-home.ts";
import * as servers from "../agents/codex/codex-remote-server.ts";
import { omoSessionFolder } from "../agents/omo/omo.ts";
import { holdSession } from "../agents/omo/session.fixture.ts";
import * as starts from "../platform/process-start.ts";
import { heldBy, proving } from "./next-held.ts";

/** A home of its own for a test, in which OmO's records are looked for too: where they lie is settled as their code is loaded. */
const inHome = (test: (folder: string) => Promise<void>) => () => withTempDir("next-omo-", async (folder) => {
  const before = process.env["HOME"], home = process.env["HOME"] = realpathSync(folder), of = spyOn(agentOf("omo")!.records!, "of").mockImplementation((running) => piRecords(".omo", undefined, () => join(home, ".omo", "agent", "sessions")).of(running));
  try { await test(home); } finally { of.mockRestore(); if (before === undefined) delete process.env["HOME"]; else process.env["HOME"] = before; }
});

it("keeps an OmO pane to the record its process holds, whatever its terminal shows, and types into no other", inHome(async (home) => {
  const cwd = process.cwd(), dir = join(home, ".omo", "agent", "sessions", omoSessionFolder(cwd));
  const write = (id: string, ...said: string[]): void => writeFileSync(join(dir, `2026-12-28T00-00-00-000Z_${id}.jsonl`), [{ type: "session", id, cwd, timestamp: "2026-12-28T00:00:00.000Z" },
    ...said.map((text, at) => ({ type: "message", id: `${id}${at}`, parentId: at ? `${id}${at - 1}` : null, message: { role: at % 2 ? "assistant" : "user", content: [{ type: "text", text }] } }))].map((line) => `${JSON.stringify(line)}\n`).join(""));
  const hold = (id: string): void => { rmSync(join(dir, "session-holders"), { recursive: true, force: true }); holdSession(dir, id, process.pid, cwd); };
  const line = readFileSync(new URL("../../../packages/agents/omo/recordings/5.1.188-working-56.ansi", import.meta.url), "utf8"), typed: Input[] = [];
  let terminal = "", busy = true;
  const none = (): never => { throw new Error("Only looks"); };
  const runtime: Runtime = proving({
    kind: "herdr-core", read: none, open: none, change: none, watched: none, seen: none,
    state: async () => ({ agent: "omo", status: busy ? "working" : "idle", mark: `${busy}`, since: 1 }),
    screen: async () => line, history: async () => terminal,
    running: async () => ({ folder: "/", processes: [{ pid: process.pid, argv: ["omo"] }], session: null }),
    type: async (_, input) => { typed.push(input); },
  });
  const chats = new Chats(runtime), found = async (by = chats) => { const { chat, unsaid } = await by.find("p"); return chat ? [/_(\w+)\.jsonl$/.exec(basename(chat.record))?.[1], chat.sure] : unsaid ? "empty" : "screen"; };
  hold("one");
  write("one", "Fix the login", "The login works again.");
  write("two", "Fix the login", "The login works again.", "And the logout");
  // a long output that is not saved yet, seen from the start of Ovis and by one that has just begun
  terminal = Array.from({ length: 300 }, (_, at) => `row ${at} of the output`).join("\n");
  expect([await found(), await found(new Chats(runtime))]).toEqual([["one", true], ["one", true]]);
  // the terminal still shows the words of another one
  terminal = "Fix the login\nThe login works again.\nAnd the logout";
  expect(await found()).toEqual(["one", true]);
  const { conversation } = await chats.read("p"), talk = new Talk(runtime, new Questions(runtime, chats), chats, new Receipts(null), new Turns());
  hold("two");
  expect(await talk.message("p", { request: "r1", conversation: conversation!, text: "Only in one", files: [] })).toMatchObject({ result: "refused", why: "conversation" });
  expect(typed).toEqual([]);
  // begun anew: the words of before are nobody's, and what went wrong now stands nowhere else
  hold("three");
  expect(await found()).toBe("empty");
  terminal += `\n${"\n".repeat(3)} Error: No key for stub`;
  expect(await found()).toBe("screen");
  hold("two");
  // the one in the next pane quotes it, and stands lower on this screen: as 251 saw it, that one was taken for certain
  const said = Array.from({ length: 12 }, (_, at) => `Step ${at} of the login is done and tried out`);
  const quote = (): void => { hold("one"); holdSession(dir, "two", process.ppid, cwd); };
  quote();
  write("one", ...said);
  write("two", ...said, "What the other one said about the login", "It is quoted here, and answered at length");
  terminal = [...said, "What the other one said about the login", "It is quoted here, and answered at length"].join("\n");
  for (busy of [false, true]) expect([await found(), await found(new Chats(runtime))]).toEqual([["one", true], ["one", true]]);
  // for a moment nothing is proven: it stays, but nothing is sent there, and one that comes anew is sure of none
  const { conversation: own } = await chats.read("p");
  rmSync(join(dir, "session-holders", "one"), { recursive: true });
  expect(await found()).toBe("screen");
  // the page stays as it was, and shows nothing of what another pane writes into that record meanwhile
  write("one", ...said, "Somebody else goes on here");
  const page = await chats.read("p");
  expect([page.conversation, page.entries.length]).toEqual([own, said.length]);
  expect(await chats.read("p", { conversation: own!, after: page.after! })).toMatchObject({ from: "record", conversation: own, fresh: false, entries: [] });
  expect(await found(new Chats(runtime))).toBe("screen");
  // once the page shows the terminal instead, it takes what is written for that
  expect(await chats.hasLeft("p", undefined)).toBe(true);
  setSystemTime(Date.now() + 4_000);
  try {
    expect(await chats.read("p")).toMatchObject({ from: "screen", conversation: null });
    expect(await chats.hasLeft("p", undefined)).toBe(false);
  } finally { setSystemTime(); }
  expect(await talk.message("p", { request: "r2", conversation: own!, text: "Only for certain", files: [] })).toMatchObject({ result: "refused", why: "conversation" });
  expect(typed).toEqual([]);
  // found by its words or held, it is one conversation, also where its folder is a link to another
  rmSync(join(dir, "session-holders"), { recursive: true });
  renameSync(dir, `${dir}-before`);
  symlinkSync(`${dir}-before`, dir);
  rmSync(join(dir, "2026-12-28T00-00-00-000Z_two.jsonl"));
  const [byWords] = await piRecords(".omo", undefined, () => dirname(dir)).of({ folder: cwd, processes: [], session: null });
  hold("one");
  expect((await new Chats(runtime).read("p")).conversation).toBe(nameOf(byWords!));
  write("two", "Fix the login");
  // where it holds two, nobody knows, and the terminal decides as for any other
  holdSession(dir, "two", process.pid, cwd);
  terminal = "nothing of either";
  busy = false;
  expect(await found(new Chats(runtime))).toEqual("screen");
}));

it.skipIf(process.platform === "win32")("looks once for the server of a Codex on --remote, and anew for another one with its number, or where nobody tells when it began", async () => {
  let where: "here" | "elsewhere" = "here", born: number | null = 1, looks = 0;
  using _home = spyOn(homes, "paneProcessStore").mockResolvedValue({ home: "/srv/codex" });
  using _server = spyOn(servers, "remoteServer").mockImplementation(async () => { looks++; return where; });
  using _born = spyOn(starts, "processStartIdentity").mockImplementation(() => born);
  const held = async (): Promise<unknown[]> => [await heldBy("codex", "p", { folder: "/shop", processes: [{ pid: 2 ** 30, argv: ["codex", "--remote", "unix:///srv/codex.sock"] }], session: null }, "herdr", false), looks];
  expect([await held(), await held()]).toEqual([[undefined, 1], [undefined, 1]]);
  // the same address leads to another PC by then, whose conversations are not here
  [where, born] = ["elsewhere", 2];
  expect(await held()).toEqual([null, 2]);
  [where, born] = ["here", null];
  expect(await held()).toEqual([undefined, 3]);
  where = "elsewhere";
  expect(await held()).toEqual([null, 4]);
});

/** An OmO at rest whose terminal ends in words that only the record of the pane beside it has, as long as `turns` says so. */
async function quoted(home: string, turns: (typed: readonly Input[]) => boolean, looked = (): void => {}, wrong = (): string => "") {
  const cwd = process.cwd(), dir = join(home, ".omo", "agent", "sessions", omoSessionFolder(cwd)), typed: Input[] = [];
  // as 251 saw it: twelve lines of its own, and under them two that only the other record has, whose first one stands on top
  const [top, ...low] = ["Mango", "Kiwi", "Plum"].map((name) => `/sample/box/workspace/shared/long/folder/that/appears/in/several/files/${name}`) as [string, ...string[]];
  const mine = Array.from({ length: 12 }, (_, at) => `AlphaOnlyRow${at}ForShopShipments`), other = [top, "NoSuchLineInThePane", ...low];
  holdSession(dir, "one", process.pid, cwd);
  holdSession(dir, "two", process.ppid, cwd);
  const write = (id: string, model: string, said: readonly string[]): string => {
    const path = join(dir, `2026-12-28T00-00-00-000Z_${id}.jsonl`);
    writeFileSync(path, [{ type: "session", id, cwd, timestamp: "2026-12-28T00:00:00.000Z" }, { type: "model_change", id: `${id}m`, parentId: null, provider: "fake", modelId: model },
      ...said.map((text, at) => ({ type: "message", id: `${id}${at}`, parentId: at ? `${id}${at - 1}` : `${id}m`, message: { role: at % 2 ? "assistant" : "user", content: [{ type: "text", text }] } }))].map((line) => `${JSON.stringify(line)}\n`).join(""));
    return nameOf(path);
  };
  const own = write("one", "mine", mine), rule = "─".repeat(40), line = (): string => typed.length === 1 && "text" in typed[0]! ? typed[0].text : "";
  write("two", "theirs", other);
  let after = 0;
  const none = (): never => { throw new Error("Only looks"); };
  const runtime: Runtime = proving({
    kind: "herdr-core", read: none, open: none, change: none, watched: none, seen: none,
    // it is gone once its terminal was read twice after Enter, so that nobody waits for a word that never comes
    state: async () => after > 3 ? null : { agent: "omo", status: "idle", mark: `m${typed.length}`, since: 1 },
    screen: async () => { looked(); return `${rule}\n❯ ${line()}\n${rule}`; },
    history: async (_, lines) => { if (typed.length > 1 && lines === 200) after += 4; return [top, ...mine, ...turns(typed) ? low : [], wrong()].join("\n"); },
    running: async () => ({ folder: "/", processes: [{ pid: process.pid, argv: ["omo"] }], session: null }),
    // the one beside it takes another model in that moment
    type: async (_, input) => { typed.push(input); if (typed.length > 1) write("two", "changed", other); },
  });
  const chats = new Chats(runtime);
  return { own, dir, typed, chats, talk: new Talk(runtime, new Questions(runtime, chats), chats, new Receipts(null), new Turns()) };
}
const enter = { key: "enter" }, message = (conversation: string | null) => ({ request: crypto.randomUUID(), conversation, text: "Only in one", files: [] });

it("shows the conversation that a message goes to, where the terminal shows more of another one", inHome(async (folder) => {
  const { own, typed, chats, talk } = await quoted(folder, () => true), { conversation } = await chats.read("p");
  expect(conversation).toBe(own);
  expect(await talk.message("p", message(conversation))).toMatchObject({ result: "delivered" });
  expect(typed).toEqual([{ text: "Only in one" }, enter]);
}));

it("presses Enter for a message though its terminal stops to look like another conversation once the words are in", inHome(async (folder) => {
  const { typed, chats, talk } = await quoted(folder, (typed) => typed.length === 0), { conversation } = await chats.read("p");
  expect(await talk.message("p", message(conversation))).toMatchObject({ result: "delivered" });
  expect(typed).toEqual([{ text: "Only in one" }, enter]);
}));

it("tells by the receipt the conversation it went to and what stood there last, and none that only looks like it", inHome(async (folder) => {
  const { own, chats, talk } = await quoted(folder, () => true), after = (await chats.read("p")).entries.at(-1)!.id;
  expect(await talk.message("p", message(null))).toMatchObject({ result: "delivered", place: { conversation: own, after } });
}));

it("takes a change of the model for done by its own record alone", inHome(async (folder) => {
  const list = spyOn(agentOf("omo")!.models!, "list").mockResolvedValue([{ id: "fake/changed", name: "changed", usual: null, efforts: [] }]);
  try {
    const { typed, chats, talk } = await quoted(folder, () => true), { program } = await chats.read("p");
    expect(await talk.model("p", { request: crypto.randomUUID(), program: program!, model: "fake/changed" })).toMatchObject({ result: "unclear" });
    expect(typed).toEqual([{ text: "/model fake/changed" }, enter]);
  } finally { list.mockRestore(); }
}));

it("types neither a message nor a change of the model where it goes to another conversation during the last look", inHome(async (folder) => {
  const list = spyOn(agentOf("omo")!.models!, "list").mockResolvedValue([{ id: "fake/changed", name: "changed", usual: null, efforts: [] }]);
  let looks = 0, leaves = Infinity;
  try {
    const { dir, typed, chats, talk } = await quoted(folder, () => false, () => {
      if (++looks !== leaves) return;
      rmSync(join(dir, "session-holders"), { recursive: true });
      holdSession(dir, "two", process.pid, process.cwd());
    });
    const { conversation, program } = await chats.read("p"), back = (): void => { rmSync(join(dir, "session-holders"), { recursive: true }); holdSession(dir, "one", process.pid, process.cwd()); };
    // the second look at its screen is the one after its conversation was asked for
    [looks, leaves] = [0, 2];
    expect(await talk.message("p", message(conversation))).toMatchObject({ result: "refused", why: "conversation" });
    back();
    [looks, leaves] = [0, 3];
    expect(await talk.model("p", { request: crypto.randomUUID(), program: program!, model: "fake/changed" })).toMatchObject({ result: "refused", why: "conversation" });
    expect([typed, looks]).toEqual([[], 3]);
    // it holds none as somebody asks, and another one by the last look
    back();
    await chats.read("p");
    rmSync(join(dir, "session-holders"), { recursive: true });
    mkdirSync(join(dir, "session-holders"));
    [looks, leaves] = [0, 3];
    expect(await talk.model("p", { request: crypto.randomUUID(), program: program!, model: "fake/changed" })).toMatchObject({ result: "refused", why: "conversation" });
    // on its way there it holds none for a moment, and nobody else is there: its terminal still shows the one before
    back();
    await chats.read("p");
    rmSync(join(dir, "session-holders"), { recursive: true });
    [looks, leaves] = [0, 2];
    mkdirSync(join(dir, "session-holders"));
    expect(await talk.message("p", message(conversation))).toMatchObject({ result: "refused", why: "conversation" });
    expect(typed).toEqual([]);
    // the words are in its line, and it goes there while the screen is read once more: no Enter
    for (const [last, act] of [[4, () => talk.message("p", message(conversation))], [5, () => talk.model("p", { request: crypto.randomUUID(), program: program!, model: "fake/changed" })]] as const) {
      back();
      await chats.read("p");
      [looks, leaves] = [0, last];
      expect(await act()).toMatchObject({ result: "unclear" });
      expect([looks >= last, typed.splice(0).length]).toEqual([true, 1]);
    }
  } finally { list.mockRestore(); }
}));

it("tells the questions of an OmO that wait for an answer, however long ago they were asked, and none that ended in another way", () => withTempDir("next-asks-", async (folder) => {
  const path = join(folder, "a.jsonl"), entry = (type: string, more: object): object => ({ type, id: crypto.randomUUID(), ...more }), message = (message: object): object => entry("message", { message });
  const asks = (id: string, waitForAnswer = false, isError = false): object[] => [
    message({ role: "assistant", content: [{ type: "toolCall", id, name: "ask_user_question", arguments: { questions: [{ header: id, question: "Which one?" }], waitForAnswer } }] }),
    ...waitForAnswer ? [] : [message({ role: "toolResult", toolCallId: id, isError, ...!isError && { details: { accepted: true, status: "pending" } } })],
  ];
  const open = (...entries: object[]) => { writeFileSync(path, entries.map((one) => `${JSON.stringify(one)}\n`).join("")); return proving({} as Runtime).asks!("omo", path).map(({ given, waits }) => [(given as { questions: { header: string }[] }).questions[0]!.header, waits]); };
  const says = Array.from({ length: 200 }, () => message({ role: "assistant", content: [{ type: "text", text: "x".repeat(9_000) }] }));
  expect(open(...asks("first"), ...says, ...asks("second"), ...asks("third", true))).toEqual([["first", false], ["second", false], ["third", true]]);
  const cancelled = entry("custom", { customType: "ask-user:settlement", data: { requestId: "cancelled", status: "cancelled" } }), answer = message({ role: "user", content: [{ type: "text", text: "[Answer to question answered]\nanswered: Yes" }] });
  expect(open(...asks("first"), ...asks("cancelled"), cancelled, ...asks("refused", false, true), ...asks("answered"), answer)).toEqual([["first", false]]);
  expect(proving({} as Runtime).asks!("pi", path)).toEqual([]);
}));

it("knows two conversations apart in which nobody has said anything yet, and keeps their names once somebody has", inHome(async (home) => {
  let looks = 0, leaves = Infinity, wrong = "";
  const to = (id: string): void => { rmSync(join(dir, "session-holders"), { recursive: true }); holdSession(dir, id, process.pid, process.cwd()); };
  const { dir, typed, chats, talk } = await quoted(home, () => false, () => { if (++looks === leaves) to("begun-b"); }, () => wrong);
  to("begun-a");
  const first = await chats.read("p");
  expect(first).toMatchObject({ from: "record", entries: [] });
  // its files are on their way for a while, and the pane goes to another one meanwhile
  to("begun-b");
  expect((await chats.read("p")).conversation).not.toBe(first.conversation);
  expect(await talk.message("p", message(first.conversation))).toMatchObject({ result: "refused", why: "conversation" });
  // what went wrong as it began is shown as the terminal's text, of that same conversation
  to("begun-a");
  wrong = " Error: No key for stub";
  expect(await chats.read("p")).toMatchObject({ from: "screen", conversation: first.conversation });
  to("begun-b");
  expect(await talk.message("p", message(first.conversation))).toMatchObject({ result: "refused", why: "conversation" });
  wrong = "";
  // or it goes there during the last look, also of who knows no conversation yet
  for (const conversation of [first.conversation, null]) {
    to("begun-a");
    [looks, leaves] = [0, 2];
    expect(await talk.message("p", message(conversation))).toMatchObject({ result: "refused", why: "conversation" });
  }
  expect(typed).toEqual([]);
  // a file whose name says one session and whose header another is of the one in its header: with nothing written of the first, and beside it
  const session = (day: string, id: string): void => writeFileSync(join(dir, `2026-10-${day}T14-40-01-192Z_begun-a.jsonl`), [{ type: "session", id, cwd: process.cwd(), timestamp: "2026-10-03T14:40:01.192Z" }, { type: "message", id: `${id}0`, parentId: null, message: { role: "user", content: `Said in ${id}` } }].map((line) => `${JSON.stringify(line)}\n`).join(""));
  for (const files of [[["03", "begun-b"]], [["02", "begun-a"], ["03", "begun-b"]]] as const) {
    for (const [day, id] of files) session(day, id);
    to("begun-b");
    const other = await chats.read("p");
    expect([other.entries.map((entry) => "text" in entry && entry.text), other.conversation === first.conversation]).toEqual([["Said in begun-b"], false]);
    // what is new of it is asked for by that name
    expect(await chats.read("p", { conversation: other.conversation!, after: other.after! })).toMatchObject({ fresh: false, entries: [], conversation: other.conversation });
    expect(await talk.message("p", message(first.conversation))).toMatchObject({ result: "refused", why: "conversation" });
  }
  to("begun-a");
  expect(await chats.read("p")).toMatchObject({ conversation: first.conversation, entries: [{ text: "Said in begun-a" }] });
  for (const day of ["02", "03"]) rmSync(join(dir, `2026-10-${day}T14-40-01-192Z_begun-a.jsonl`));
  expect(typed).toEqual([]);
  // the end of a time in a person's own name for a file is no time
  expect(new Set(["eastZ_notes", "westZ_notes", "2026-12-28T00-00-00-000Z_notes", "notes"].map((name) => nameOf(join(dir, `${name}.jsonl`)))).size).toBe(4);
  to("begun-a");
  expect(await talk.message("p", message(first.conversation))).toMatchObject({ result: "delivered" });
  writeFileSync(join(dir, "2026-12-28T00-00-00-000Z_begun-a.jsonl"), [{ type: "session", id: "begun-a", cwd: process.cwd(), timestamp: "2026-12-28T00:00:00.000Z" }, { type: "message", id: "a0", parentId: null, message: { role: "user", content: "Only in one" } }].map((line) => `${JSON.stringify(line)}\n`).join(""));
  leaves = Infinity;
  expect(await chats.read("p")).toMatchObject({ conversation: first.conversation, entries: [{ text: "Only in one" }] });
}));

it("types nothing for a conversation that an OmO may be leaving, though the list saw it alone a moment ago", inHome(async (home) => {
  const { own, dir, typed, chats, talk } = await quoted(home, () => false), cwd = process.cwd();
  // it had this one before, so no new folder tells that it takes it up again
  mkdirSync(join(dir, "session-holders", "earlier"));
  writeFileSync(join(dir, "2026-12-28T00-00-00-000Z_earlier.jsonl"), `${JSON.stringify({ type: "session", id: "earlier", cwd, timestamp: "2026-12-28T00:00:00Z" })}\n`);
  // long after the last change of that folder, and all of it within the second for which the list is kept
  setSystemTime(new Date(Date.now() + 60_000));
  using _clock = spyOn(performance, "now").mockImplementation(() => 5_000_000);
  try {
    expect((await chats.read("p")).conversation).toBe(own);
    // as /resume does: the next one is noted while this one still is
    holdSession(dir, "earlier", process.pid, cwd);
    expect(await talk.message("p", message(own))).toMatchObject({ result: "refused", why: "conversation" });
    rmSync(join(dir, "session-holders", "one"), { recursive: true });
    expect(await talk.message("p", message(own))).toMatchObject({ result: "refused", why: "conversation" });
    expect(typed).toEqual([]);
  } finally { setSystemTime(); }
}));
