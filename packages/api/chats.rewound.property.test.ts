/** What of a conversation of Claude's the chat shows after somebody went back in it, read afresh and by a page that follows it, with real records and stand-ins for the runtime and the screen (fast-check). */
import { afterAll, beforeAll, expect, it } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fc } from "../protocol/property.test-helpers.ts";
import type { Entry } from "../wire/v1.ts";
import { Chats } from "./chats.ts";
import type { Runtime } from "./runtime.ts";

const NAMES = ["HOME", "USERPROFILE", "CLAUDE_CONFIG_DIR"], before = NAMES.map((name) => process.env[name]);
let root = "", count = 0;
beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "rewound-")));
  process.env["HOME"] = process.env["USERPROFILE"] = root;
  process.env["CLAUDE_CONFIG_DIR"] = join(root, ".claude");
  mkdirSync(join(root, ".claude", "projects", "-shop"), { recursive: true });
});
afterAll(() => {
  for (const [at, name] of NAMES.entries()) if (before[at] === undefined) delete process.env[name]; else process.env[name] = before[at];
  rmSync(root, { recursive: true, force: true });
});

/** What a person runs in Claude's line, as Claude writes it down (2.1.304 to 2.1.354), each with what the chat shows of it. */
const COMMANDS: readonly ((n: number, long: string) => { lines: (object | ((last: string | null) => object))[]; shows: string[] })[] = [
  (n, long) => ({ lines: [{ type: "system", subtype: "local_command", content: "<command-name>/context</command-name>\n<command-message>context</command-message>\n<command-args></command-args>" }, { type: "system", subtype: "local_command", content: `<local-command-stdout>Usage ${n}${long}</local-command-stdout>` }], shows: [`note: Usage ${n}`] }),
  (n, long) => ({ lines: [{ type: "user", message: { role: "user", content: `<bash-input>echo ${n}</bash-input>` } }, { type: "user", message: { role: "user", content: `<bash-stdout>${n}${long}</bash-stdout><bash-stderr></bash-stderr>` } }], shows: [`user: ! echo ${n}`, `note: ${n}`] }),
  (n) => ({ lines: [{ type: "user", message: { role: "user", content: `<command-name>/model</command-name>\n<command-message>model</command-message>\n<command-args>${n}</command-args>` } }, { type: "user", message: { role: "user", content: `<local-command-stdout>Kept model as ${n}</local-command-stdout>` } }], shows: [`user: /model ${n}`, `note: Kept model as ${n}`] }),
  (n) => ({ lines: [{ type: "system", subtype: "informational", content: `Unknown command: /nothing-${n}` }], shows: [`note: Unknown command: /nothing-${n}`] }),
  // what it leaves of the conversation begins a chain of its own, and names the line that it goes on from otherwise
  (n) => ({ lines: [{ type: "system", subtype: "local_command", content: "<command-name>/compact</command-name>" }, (last) => ({ type: "system", subtype: "compact_boundary", parentUuid: null, logicalParentUuid: last, content: "Conversation compacted" }), { type: "user", isCompactSummary: true, message: { role: "user", content: `Summary ${n}` } }, { type: "system", subtype: "local_command", content: `<local-command-stdout>Compacted ${n}</local-command-stdout>` }], shows: [`note: Summary ${n}`, `note: Compacted ${n}`] }),
];
const said = fc.oneof(
  { weight: 3, arbitrary: fc.record({ what: fc.constant("says" as const), long: fc.boolean() }) },
  { weight: 2, arbitrary: fc.record({ what: fc.constant("goes back" as const), to: fc.nat(5) }) },
  { weight: 3, arbitrary: fc.record({ what: fc.constantFrom("runs" as const, "runs beside" as const), which: fc.nat(COMMANDS.length - 1), long: fc.boolean() }) },
);

it("shows a conversation of Claude's as it stands, however somebody went back in it and whatever they typed first then (#1500, #1577)", async () => {
  await fc.assert(fc.asyncProperty(fc.array(said, { maxLength: 9 }), async (all) => {
    const id = `${(++count).toString(16).padStart(8, "0")}-4b5c-4d6e-8f70-81a2b3c4d5e6`, path = join(root, ".claude", "projects", "-shop", `${id}.jsonl`), long = ` ${"x".repeat(300_000)}`;
    let lines = 0, stands: string[] = [];
    const write = (line: object, parent: string | null): string => {
      const uuid = `${id}-${++lines}`;
      appendFileSync(path, `${JSON.stringify({ parentUuid: parent, isSidechain: false, uuid, sessionId: id, cwd: "/shop", timestamp: "2026-12-30T10:00:00.000Z", ...line })}\n`);
      return uuid;
    };
    /** From where the conversation goes on, the last line that it went on with, and what stood there once each of them was written. */
    let tip: string | null = null, last: string | null = null, /** Only commands came since somebody went back: what is run beside these is told no more. */ isOpen = false;
    const stood = new Map<string | null, string[]>([[null, []]]), prompts: { id: string; from: string | null }[] = [];
    /** Whoever goes on from an earlier line leaves behind all that was written since, also what was run beside the conversation. */
    const goesOn = (line: object, ...shows: string[]): string => {
      const isBack = tip !== last;
      if (isBack || isOpen) stands = stood.get(tip)!;
      isOpen = (isBack || isOpen) && !("promptSource" in line);
      stands = [...stands, ...shows];
      tip = last = write(line, tip);
      stood.set(tip, stands);
      return tip;
    };
    const says = (n: number, isLong: boolean): void => {
      const from = tip;
      prompts.push({ from, id: goesOn({ type: "user", promptSource: "typed", permissionMode: "default", origin: { kind: "human" }, message: { role: "user", content: `Word ${n}` } }, `user: Word ${n}`) });
      goesOn({ type: "assistant", message: { role: "assistant", model: "claude-opus-5-6", stop_reason: "end_turn", content: [{ type: "text", text: `Answer ${n}${isLong ? long : ""}` }] } }, `text: Answer ${n}`);
      goesOn({ type: "system", subtype: "turn_duration", durationMs: 5 });
    };
    const runtime = {
      kind: "herdr", history: async () => "", state: async () => ({ agent: "claude", status: "idle", mark: "1", since: 1 }),
      running: async () => ({ folder: "/shop", processes: [], session: null, held: async () => path }),
    } as unknown as Runtime, follows = new Chats(runtime);
    const shown = (entries: readonly Entry[]): string[] => entries.map((entry) => `${entry.type}: ${"text" in entry ? entry.text.slice(0, 40).split(/ x{5}/)[0]!.trim() : ""}`);
    says(0, false);
    let page = await follows.read("p");
    for (const [at, one] of all.entries()) {
      let isSure = true;
      if (one.what === "says") says(at + 1, one.long);
      // Claude writes that down with the next thing that is typed
      else if (one.what === "goes back") { const [to] = prompts.splice(Math.min(one.to, prompts.length - 1)); if (to) tip = to.from; continue; }
      else {
        const { lines: written, shows } = COMMANDS[one.which]!(at + 1, one.long ? long : ""), beside = one.what === "runs beside" ? prompts[at % Math.max(1, prompts.length)]?.id : undefined;
        if (beside === undefined) for (const [n, line] of written.entries()) goesOn(typeof line === "function" ? line(tip) : line, ...n === 0 ? shows : []);
        else {
          // it hangs from an earlier line though nobody went back, which is known only as the conversation goes on from where it was
          let own = beside;
          for (const line of written) own = write(typeof line === "function" ? line(own) : line, own);
          [stands, isSure] = [[...stands, ...shows], false];
        }
      }
      const next = await follows.read("p", { conversation: page.conversation!, after: page.after! });
      // one that is told again takes the place of what it was
      page = next.fresh ? next : { ...next, entries: [...page.entries.filter(({ id }) => !next.entries.some((entry) => entry.id === id)), ...next.entries] };
      if (!isSure) continue;
      expect([one.what, shown(page.entries)]).toEqual([one.what, stands]);
      expect([one.what, shown((await new Chats(runtime).read("p", { once: true })).entries)]).toEqual([one.what, stands]);
    }
  }), { numRuns: 60, examples: [
    [[{ what: "says", long: false }, { what: "goes back", to: 1 }, { what: "runs", which: 0, long: false }, { what: "says", long: false }]],
    [[{ what: "says", long: false }, { what: "goes back", to: 1 }, { what: "runs", which: 4, long: false }, { what: "runs", which: 3, long: false }]],
    [[{ what: "says", long: false }, { what: "runs beside", which: 0, long: false }, { what: "says", long: false }]],
  ] });
});
