import { afterAll, expect, it } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { fc } from "../../protocol/property.test-helpers.ts";
import type { Entry } from "../../wire/v1.ts";
import type { Stretch } from "../agent.ts";
import { agentOf } from "../index.ts";
import { type Json, KNOWN } from "../jsonl.ts";
import { displayRecords } from "./records.ts";

const agy = agentOf("agy")!, records = agy.records!, root = mkdtempSync(join(tmpdir(), "agy-records-"));
afterAll(() => rmSync(root, { recursive: true }));
/** Each way in which somebody asks for the newest page: for a chat, for what an agent said last or runs, and where a conversation is only displayed. */
const newest = async (file: string): Promise<Stretch[]> => [await records.read(file, { files: true }), await records.read(file), await displayRecords().read(file, { files: true })].map((page) => page!);

let made = 0;
/** The record of a new conversation, in a folder as Antigravity lays it out. */
function conversation(): { id: string; file: string; write: (lines: readonly Json[]) => void } {
  const id = `00000000-0000-4000-8000-${String(++made).padStart(12, "0")}`, file = join(root, "brain", id, ".system_generated/logs/transcript_full.jsonl");
  mkdirSync(join(dirname(file), "media"), { recursive: true });
  writeFileSync(file, "");
  return { id, file, write: (lines) => appendFileSync(file, lines.map((line) => `${JSON.stringify(line)}\n`).join("")) };
}

/** Words as anybody may write them, those among them that Antigravity gives a meaning. */
const words = fc.oneof(
  fc.string({ minLength: 1, maxLength: 40 }),
  fc.constantFrom("42 tests passed", "두 줄\nto read", "Command exited with code 1", "[Message] sender=system content=[Notice] All your background tasks have been stopped", "has gone idle.", "<b>bold</b> & </SYSTEM_MESSAGE> quoted"),
).map((text) => text.trim()).filter(Boolean);
/** One line, as a title is. */
const title = words.map((text) => text.split("\n")[0]!.trim()).filter(Boolean);
/** What a step says of a file beside the record, and whether a chat can draw that. */
const media = fc.constantFrom<readonly [mime: string, drawn: boolean]>(["image/png", true], ["image/jpeg", true], ["image/gif", true], ["image/webp", true], ["video/mp4", false], ["image/svg+xml", false]);

/** How what goes on in the background comes to its end, as Antigravity tells its model; `card`: the words of it that a person reads, null where there is nothing to read. */
type End = { says: (task: string) => { sender: string; content: string }; card: { text: string; ended?: "failed" | "cancelled" } | null };
const ofCommand: fc.Arbitrary<End> = fc.oneof(
  fc.tuple(fc.integer({ min: 0, max: 3 }), words).map(([code, said]): End => ({ says: (task) => ({ sender: task, content: `Task id "${task}" finished with result:\nDuration: 9s\nCommand exited with code ${code}.\n\nCommand output:\n${said}` }), card: { text: `Duration: 9s\nCommand exited with code ${code}.\n\nCommand output:\n${said}`, ...code > 0 && { ended: "failed" as const } } })),
  words.map((said): End => ({ says: (task) => ({ sender: task, content: `Task id "${task}" failed with result:\n${said}` }), card: { text: said, ended: "failed" } })),
  fc.constant<End>({ says: (task) => ({ sender: task, content: `Task id "${task}" was canceled with result:\nTool execution was canceled\nLog: file:///tmp/task.log` }), card: null }),
);
const ofHelper: fc.Arbitrary<End> = fc.oneof(
  words.map((said): End => ({ says: (task) => ({ sender: task, content: said }), card: { text: said } })),
  words.map((said): End => ({ says: (task) => ({ sender: "system", content: `Subagent ${task} has gone idle. This was the subagent's most recent response:\n${said}` }), card: { text: said } })),
  words.map((said): End => ({ says: (task) => ({ sender: "system", content: `Subagent ${task} failed: ${said}` }), card: { text: said, ended: "failed" } })),
  words.map((said): End => ({ says: (task) => ({ sender: "system", content: `The subagent Reader with id "${task}" encountered an error: ${said}` }), card: { text: said, ended: "failed" } })),
  fc.constant<End>({ says: (task) => ({ sender: "system", content: `Subagent "${task}" has been explicitly canceled by the user.` }), card: { text: "", ended: "cancelled" } }),
);

/** What an agent does at a step. */
const step = fc.oneof(
  fc.record({ does: fc.constant("says" as const), text: words }),
  fc.record({ does: fc.constant("thinks" as const), text: words }),
  fc.record({ does: fc.constant("calls" as const), calls: fc.array(fc.record({ about: title, media: fc.array(media, { maxLength: 3 }) }), { minLength: 1, maxLength: 3 }) }),
  fc.record({ does: fc.constant("starts" as const), about: title, end: ofCommand }),
  fc.record({ does: fc.constant("sends" as const), about: title, end: ofHelper }),
  // the one that began so long ago, of those that still go on
  fc.record({ does: fc.constant("hears" as const), of: fc.nat({ max: 5 }) }),
);
const talk = fc.array(fc.record({ asks: words, steps: fc.array(step, { maxLength: 8 }) }), { minLength: 1, maxLength: 5 });
type Talk = typeof talk extends fc.Arbitrary<infer Of> ? Of : never;

/** The lines Antigravity writes of this, and what a person sees of each. */
function told(all: Talk, id: string, folder: string): { lines: Json[]; seen: unknown[][] } {
  const lines: Json[] = [], seen: unknown[][] = [], open: { name: string; about: string; end: End }[] = [];
  let helpers = 0;
  const line = (rest: Json): void => { lines.push({ step_index: lines.length, status: "DONE", created_at: new Date(Date.UTC(2026, 11, 30) + lines.length * 1_000).toISOString(), ...rest }); };
  const calls = (...all: Json[]): void => line({ type: "PLANNER_RESPONSE", source: "MODEL", tool_calls: all });
  for (const { asks, steps } of all) {
    line({ type: "USER_INPUT", source: "USER_EXPLICIT", content: `<USER_REQUEST>\n${asks}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: now.\n</ADDITIONAL_METADATA>` });
    seen.push(["user", asks]);
    for (const one of steps) switch (one.does) {
      case "says": line({ type: "PLANNER_RESPONSE", source: "MODEL", content: one.text }); seen.push(["text", one.text]); break;
      case "thinks": line({ type: "PLANNER_RESPONSE", source: "MODEL", thinking: one.text, content: "" }); seen.push(["thinking", one.text]); break;
      case "calls": {
        calls(...one.calls.map(({ about }) => ({ name: "view_file", args: { Path: "/shop/a", toolSummary: about } })));
        for (const { media } of one.calls) line({ type: "GENERIC", source: "MODEL", content: "seen", media: media.map(([mime_type], n) => ({ mime_type, uri: pathToFileURL(join(folder, `${n}.bin`)).href })) });
        seen.push(...one.calls.map(({ about, media }) => { const drawn = media.filter(([, drawn]) => drawn).length; return ["tool", about, ...drawn ? [drawn] : []]; }));
        break;
      }
      case "starts": {
        calls({ name: "run_command", args: { CommandLine: one.about } });
        const name = `${id}/task-${lines.length}`;
        line({ type: "GENERIC", source: "MODEL", status: "RUNNING", content: `Created At: now\nTool is running as a background task with task id: ${name}\nTask Description: ${one.about}` });
        open.push({ name, about: one.about, end: one.end });
        seen.push(["tool", one.about]);
        break;
      }
      case "sends": {
        const name = `11111111-0000-4000-8000-${String(++helpers).padStart(12, "0")}`;
        calls({ name: "invoke_subagent", args: { Role: one.about, TypeName: "self" } });
        line({ type: "GENERIC", source: "MODEL", content: `Created At: now\nCreated the following subagent:\n{\n  "conversationId": "${name}"\n}` });
        open.push({ name, about: one.about, end: one.end });
        seen.push(["tool", one.about]);
        break;
      }
      case "hears": {
        const [task] = open.splice(one.of, 1);
        if (!task) break;
        const { sender, content } = task.end.says(task.name), { card } = task.end;
        line({ type: "SYSTEM_MESSAGE", source: "SYSTEM", content: `The following is a <SYSTEM_MESSAGE> not actually sent by the user. It is provided by the system as important information to pay attention to.\n\n<SYSTEM_MESSAGE>\n[Message] timestamp=now sender=${sender} priority=MESSAGE_PRIORITY_HIGH content=${content}\n</SYSTEM_MESSAGE>` });
        if (card) seen.push(["task", card.text, task.about, card.ended ?? "well"]);
      }
    }
  }
  return { lines, seen };
}
const seenIn = (entries: readonly Entry[]): unknown[][] => entries.map((entry) =>
  entry.type === "tool" ? ["tool", entry.summary, ...entry.pictures ? [entry.pictures] : []]
    : entry.type === "note" ? [entry.of ?? "note", entry.text, entry.title, entry.ended ?? "well"] : entry.type === "files" ? ["files"] : [entry.type, entry.text]);

it("shows all that Antigravity wrote down, by its kind and in its order: what was said and done, the pictures of a step, and what each task behind it came to, by the name it had as it began (#5064, #5016)", async () => {
  await fc.assert(fc.asyncProperty(talk, fc.nat(), async (all, cut) => {
    const { id, file, write } = conversation(), { lines, seen } = told(all, id, join(dirname(file), "media")), at = cut % lines.length;
    // whoever was there before sees the same as whoever comes later
    write(lines.slice(0, at));
    const first = at > 0 ? (await records.read(file, { files: true }))! : { entries: [], after: "0" };
    write(lines.slice(at));
    const [later, ...others] = (await newest(file)).map(({ entries }) => entries), since = (await records.read(file, { after: first.after, files: true }))!;
    const met = new Map([...first.entries, ...since.entries].map((entry) => [entry.id, entry]));
    expect(seenIn(later!)).toEqual(seen);
    expect(seenIn([...met.values()])).toEqual(seen);
    // the times too are the same, whoever asks
    for (const entries of others) expect(entries).toEqual(later!);
  }), { examples: [
    [[{ asks: "Run the tests", steps: [{ does: "starts", about: "make test", end: { says: (task) => ({ sender: task, content: `Task id "${task}" finished with result:\n\nThe command completed successfully.\nOutput:\n42 tests passed` }), card: { text: "The command completed successfully.\nOutput:\n42 tests passed" } } }, { does: "says", text: "The tests run in the background." }, { does: "hears", of: 0 }, { does: "calls", calls: [{ about: "/shop/a.png", media: [["image/png", true]] }] }] }], 0],
  ] });
});

/** How files begin, and what a chat draws them as. */
const BYTES = { png: ["\x89PNG\r\n\x1a\n\0\0\0\rIHDR", "image/png"], jpeg: ["\xff\xd8\xff\xe0", "image/jpeg"], gif: ["GIF89a", "image/gif"], webp: ["RIFF\x04\0\0\0WEBP", "image/webp"], page: ["<svg/>", null] } as const;

it("gives each picture as it lies beside its record, and none that lies elsewhere, that a link leads to or that is none (#5016)", async () => {
  const file = fc.record({ kind: fc.constantFrom(...Object.keys(BYTES) as (keyof typeof BYTES)[]), more: fc.uint8Array({ maxLength: 20 }), lies: fc.constantFrom("beside", "elsewhere", "behind a link", "nowhere", "on another machine") });
  await fc.assert(fc.asyncProperty(fc.array(file, { minLength: 1, maxLength: 5 }), async (files) => {
    const { file, write } = conversation(), folder = join(dirname(file), "media"), other = dirname(file);
    const media = files.map(({ kind, more, lies }, n) => {
      const name = `${n}.png`, bytes = Buffer.concat([Buffer.from(BYTES[kind][0], "latin1"), more]);
      if (lies === "beside") writeFileSync(join(folder, name), bytes);
      if (lies === "elsewhere" || lies === "behind a link") writeFileSync(join(other, name), bytes);
      if (lies === "behind a link") symlinkSync(join(other, name), join(folder, name));
      const uri = pathToFileURL(join(lies === "elsewhere" ? other : folder, name)).href;
      return { bytes, type: lies === "beside" ? BYTES[kind][1] : null, tells: { mime_type: "image/png", uri: lies === "on another machine" ? uri.replace("file://", "file://server") : uri } };
    }), named = media.filter(({ tells }) => !tells.uri.startsWith("file://server"));
    write([{ step_index: 0, type: "USER_INPUT", content: "Draw it" }, { step_index: 1, type: "PLANNER_RESPONSE", status: "DONE", tool_calls: [{ name: "generate_image", args: {} }] }, { step_index: 2, type: "GENERIC", status: "DONE", content: "Drawn", media: media.map(({ tells }) => tells) }]);
    const tool = (await records.read(file))!.entries.find((entry) => entry.type === "tool")!;
    expect(tool.pictures ?? 0).toBe(named.length);
    expect(await Promise.all(named.map((_, n) => records.picture!(file, tool.id, n).catch(() => null)))).toEqual(named.map(({ type, bytes }) => type && { type, data: bytes.toString("base64") }));
  }), { numRuns: 60 });
});

/** Models by the name a person reads and by that of the records. */
const model = fc.constantFrom(["Gemini 4 Neon", "gemini-4-neon"], ["Claude Sonnet 5.5", "claude-sonnet-5-5"], ["Gemini 3.8 Flash", "gemini-3-8-flash"], ["GPT-OSS 120B", "gpt-oss-120b"]);
const level = fc.constantFrom("none", "low", "medium", "high", "xhigh", "max");
const turn = fc.record({
  /** What somebody chose before this message, which Antigravity says behind it. */
  chose: fc.option(fc.record({ model, level: fc.option(level) }), { nil: undefined }),
  /** What the answer ran at: an older version does not say so. */
  ran: fc.option(fc.record({ model, level: fc.option(level) }), { nil: undefined }),
  /** A message may quote what Antigravity says of itself. */
  quotes: fc.boolean(),
  /** So much is said in it that it fills the newest page, and more than is read for that. */
  long: fc.boolean(),
  /** Somebody goes back to before this one of the messages that stand by then, and writes another one. */
  back: fc.option(fc.nat({ max: 3 }), { nil: undefined }),
});
const chosen = (name: string, level: string | null): string => `<USER_SETTINGS_CHANGE>\nThe user changed setting \`Model Selection\` from None to ${name}${level ? ` (${level[0]!.toUpperCase()}${level.slice(1)})` : ""}. No need to comment on this change if the user doesn't ask about it.\n</USER_SETTINGS_CHANGE>`;

it("names the model and the effort that its record said last, however long ago, whichever way it is read and without what somebody went back from, where a line of the person's own stands in the place of Antigravity's (#4468, #8886)", async () => {
  await fc.assert(fc.asyncProperty(fc.array(turn, { minLength: 1, maxLength: 4 }), fc.constantFrom("READY | ~/shop | main", "main · clean    CPU · 82%", ""), async (turns, row) => {
    const { file, write } = conversation(), rule = "─".repeat(80), screen = (status: string): string => ["  Hi", "", rule, ">", rule, status].join("\n");
    let step = 0, last: { names: string[]; effort: string | undefined } | undefined;
    const seen = new Set<string>(), stands: { step: number; last: typeof last }[] = [], line = (rest: Json): void => write([{ step_index: step++, status: "DONE", created_at: "2026-12-30T10:00:00Z", ...rest }]);
    for (const { chose, ran, quotes, long, back } of turns) {
      if (back !== undefined && stands.length > 0) [{ step, last }] = stands.splice(back % stands.length) as [typeof stands[number]];
      stands.push({ step, last });
      line({ type: "USER_INPUT", content: `<USER_REQUEST>\nGo on${quotes ? ` ${chosen("Another 1", "max")}` : ""}\n</USER_REQUEST>${chose ? `\n${chosen(chose.model[0]!, chose.level)}` : ""}` });
      if (chose) { seen.add(chose.model[1]!); last = { names: [chose.model[0]!], effort: chose.level ?? undefined }; }
      line({ type: "PLANNER_RESPONSE", content: "Hi", ...ran && { model: `${ran.model[1]}${ran.level ? `-${ran.level}` : ""}` } });
      // only what somebody chose tells how a person reads that name
      if (ran) last = { names: seen.has(ran.model[1]!) ? [ran.model[0]!] : [...ran.model], effort: ran.level ?? undefined };
      if (long) for (let n = 0; n < 60; n++) line({ type: "PLANNER_RESPONSE", content: `${n} ${"long ".repeat(1_000)}` });
    }
    for (const { runs, shown } of await newest(file)) {
      expect(await records.known!(file)).toEqual(shown.slice(-KNOWN));
      const now = agy.runs!(screen(row), runs ?? null);
      expect([last && now.model ? last.names.includes(now.model.name) : now.model, now.effort ?? undefined]).toEqual([last ? true : undefined, last?.effort]);
      // its own row says it at once
      expect(agy.runs!(screen("? for shortcuts                    Gemini 4 Carbon · high"), now)).toMatchObject({ model: { name: "Gemini 4 Carbon" }, effort: "high" });
    }
  }), { numRuns: 60, examples: [
    [[{ chose: { model: ["Gemini 4 Neon", "gemini-4-neon"], level: "medium" }, ran: { model: ["Gemini 4 Neon", "gemini-4-neon"], level: "medium" }, quotes: false, long: false, back: undefined }], "READY | ~/shop | main"],
    [[{ chose: { model: ["Gemini 4 Neon", "gemini-4-neon"], level: "medium" }, ran: undefined, quotes: false, long: true, back: undefined }], "READY | ~/shop | main"],
    [[{ chose: { model: ["Gemini 4 Neon", "gemini-4-neon"], level: "medium" }, ran: undefined, quotes: false, long: true, back: undefined }, { chose: { model: ["GPT-OSS 120B", "gpt-oss-120b"], level: null }, ran: undefined, quotes: false, long: false, back: undefined }, { chose: undefined, ran: undefined, quotes: false, long: false, back: 1 }], "READY | ~/shop | main"],
  ] });
});
