import { afterAll, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Claim, Picture } from "../agents/agent.ts";
import { agentOf } from "../agents/index.ts";
import { fc } from "../protocol/property.test-helpers.ts";
import { Chats } from "./chats.ts";
import type { Runtime } from "./runtime.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "chats-"))), FIRST = Bun.stripANSI(readFileSync(new URL("../agents/dsh-tui/recordings/0.19.0-draft-empty.ansi", import.meta.url), "utf8"));
afterAll(() => rmSync(root, { recursive: true }));

let made = 0;
/** A conversation of DeepSeek Harness in which so many messages were answered: its log, and the screen of that. */
function conversation(name: string, messages: number): { log: string; said: string[]; screen: string } {
  const folder = join(root, String(++made)), log = join(folder, "session.v4.jsonl"), said = Array.from({ length: messages }, (_, at) => [`Bake ${name} number ${at}`, `The ${name} ${at} is in the oven.`]).flat();
  mkdirSync(folder);
  const rows = [{ type: "session", version: 4, id: String(made), cwd: "/shop", delegationDepth: 0 }, ...said.map((text, at) => at % 2
    ? { type: "assistant/message", seq: at, time: at, data: { message: { role: "assistant", content: [{ type: "text", text }] } } } : { type: "user/message", seq: at, time: at, data: { source: { kind: "user" }, content: [{ type: "text", text }] } })];
  writeFileSync(log, rows.map((row) => `${JSON.stringify(row)}\n`).join(""));
  const box = "─".repeat(70);
  return { log, said, screen: [...said.flatMap((text, at) => [`  ${at % 2 ? "●" : "❯"} ${text}`, ""]), `  ╭${box}╮`, `  │ ❯${" ".repeat(68)}│`, `  ╰${box}╯`, "   deepseek-flash · max · shop"].join("\n") };
}

it("shows the conversation that a DeepSeek Harness is in, also once it has let go of that one's lock, and an empty one where somebody began anew (#2453)", async () => {
  await fc.assert(fc.asyncProperty(fc.array(fc.constantFrom("speaks" as const, "rests" as const, "begins anew" as const), { minLength: 1, maxLength: 8 }), async (story) => {
    let claim: Claim = undefined, terminal = FIRST, looks = 0, said: string[] = [], had: string | undefined;
    const chats = new Chats({
      kind: "herdr", state: async () => ({ agent: "dsh-tui", status: "idle", mark: String(looks), since: 1 }), history: async () => terminal, screen: async () => terminal,
      running: async () => ({ folder: "/shop", processes: [{ pid: 7, argv: ["node"] }], session: null, held: () => claim }),
    } as Partial<Runtime> as Runtime);
    for (const happens of ["begins anew" as const, ...story]) {
      looks++;
      if (happens === "speaks") { const one = conversation(`loaf${looks}`, 2); claim = had = one.log; ({ said, screen: terminal } = one); }
      // a new conversation has no log before something is said in it, and its program holds no lock then
      if (happens === "begins anew") { terminal = FIRST; said = []; }
      if (happens !== "speaks") claim = had && { among: [had] };
      const { from, entries } = await chats.read("p");
      expect([happens, from, entries.flatMap((entry) => "text" in entry ? [entry.text] : [])]).toEqual([happens, "record", said]);
    }
  }), { numRuns: 40, examples: [[["speaks", "rests", "begins anew", "speaks"]]] });
});

/** How a file beside a record begins, and what a chat draws it as. */
const FILES = { png: ["\x89PNG\r\n\x1a\n", "image/png"], gif: ["GIF89a", "image/gif"], page: ["<svg/>", null] } as const;
/** What a step of Antigravity's looked at, and whether a command that it left behind is over by the next one. */
const looks = fc.record({ files: fc.array(fc.constantFrom(...Object.keys(FILES) as (keyof typeof FILES)[]), { maxLength: 2 }), leaves: fc.boolean() });

it.skipIf(process.platform !== "linux")("tells of a conversation of Antigravity that a pane only displays all that it tells of the pane's own: each page, what runs, each tool and each picture (#8886)", async () => {
  const agent = agentOf("agy")!, had = process.env["ANTIGRAVITY_APP_DATA_DIR"], home = process.env["ANTIGRAVITY_APP_DATA_DIR"] = join(root, "antigravity");
  try {
    await fc.assert(fc.asyncProperty(fc.array(looks, { minLength: 1, maxLength: 4 }), fc.boolean(), async (all, isLong) => {
      const id = `00000000-0000-4000-8000-${String(++made).padStart(12, "0")}`, record = join(home, "brain", id, ".system_generated/logs/transcript_full.jsonl"), media = join(dirname(record), "media"), lines: object[] = [];
      mkdirSync(media, { recursive: true });
      const line = (rest: object): void => { lines.push({ step_index: lines.length, status: "DONE", created_at: new Date(Date.UTC(2026, 11, 30) + lines.length * 1_000).toISOString(), ...rest }); }, calls = (name: string, args: object): void => line({ type: "PLANNER_RESPONSE", source: "MODEL", tool_calls: [{ name, args }] });
      line({ type: "USER_INPUT", content: "<USER_REQUEST>\nLook around\n</USER_REQUEST>\n<USER_SETTINGS_CHANGE>\nThe user changed setting `Model Selection` from None to Gemini 4 Neon (High).\n</USER_SETTINGS_CHANGE>" });
      const drawn: (Picture | null)[][] = [];
      for (const [n, { files, leaves }] of all.entries()) {
        const task = `${id}/task-${n}`;
        if (leaves) { calls("run_command", { CommandLine: `make ${n}` }); line({ type: "GENERIC", status: "RUNNING", content: `Tool is running as a background task with task id: ${task}` }); }
        // so much that what was chosen and begun before it stands pages before the end
        if (isLong && n === 0) for (let n = 0; n < 60; n++) line({ type: "PLANNER_RESPONSE", content: `${n} ${"long ".repeat(1_000)}` });
        if (leaves) line({ type: "SYSTEM_MESSAGE", source: "SYSTEM", content: `[Message] sender=${task} content=Task id "${task}" finished with result:\nBuilt.` });
        calls("view_file", { Path: `/shop/${n}` });
        line({ type: "GENERIC", content: "seen", media: files.map((kind, at) => { const path = join(media, `${n}.${at}`); writeFileSync(path, FILES[kind][0], "latin1"); return { mime_type: "image/png", uri: pathToFileURL(path).href }; }) });
        drawn.push(files.map((kind) => FILES[kind][1] && { type: FILES[kind][1], data: Buffer.from(FILES[kind][0], "latin1").toString("base64") }));
      }
      writeFileSync(record, lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
      const { dev, ino } = statSync(record), told: unknown[] = [];
      for (const chat of [{ record, conversation: "own", records: agent.records!, agrees: true, sure: true }, null]) {
        const chats = new Chats({ kind: "herdr", agyDisplay: async () => ({ path: record, identity: `${dev}:${ino}`, owner: "7", closed: false }) } as Partial<Runtime> as Runtime);
        chats.find = async () => ({ terminal: "", folder: "/shop", processes: [], agent, program: undefined, chat });
        const { conversation, ...newest } = await chats.read("p"), pages = [newest.entries];
        for (let { before } = newest; before !== null;) { const older = await chats.read("p", { conversation: conversation!, before }); pages.unshift(older.entries); ({ before } = older); }
        const entries = pages.flat(), tools = entries.filter((entry) => entry.type === "tool" && entry.name === "view_file");
        const pictures = await Promise.all(tools.map(({ id }, at) => Promise.all(drawn[at]!.map((_, n) => chats.picture("p", conversation!, id, n).catch(() => null)))));
        expect(pictures).toEqual(drawn);
        told.push({ newest, entries, details: await Promise.all(entries.map(({ id }) => chats.detail("p", conversation!, id))) });
      }
      expect(told[1]).toEqual(told[0]);
    }), { numRuns: 40, examples: [[[{ files: ["png"], leaves: true }], false], [[{ files: [], leaves: true }], true]] });
  } finally { if (had === undefined) delete process.env["ANTIGRAVITY_APP_DATA_DIR"]; else process.env["ANTIGRAVITY_APP_DATA_DIR"] = had; }
});
