import { Database } from "bun:sqlite";
import { afterAll, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fc } from "../../protocol/property.test-helpers.ts";
import type { Entry } from "../../wire/v1.ts";
import { agentOf } from "../index.ts";
import type { Json } from "../jsonl.ts";

const records = agentOf("opencode")!.records!, root = mkdtempSync(join(tmpdir(), "opencode-records-"));
afterAll(() => rmSync(root, { recursive: true }));

/** OpenCode 1 has the parts of a message in rows of their own, 2 has them in the message, and since 2.4 what a model said may stand apart again, as pictures do. */
type Version = "1" | "2" | "2.4";
let made = 0;
class Store {
  readonly record: string;
  readonly #db: Database;
  #seq = 0;
  constructor(readonly version: Version) {
    const path = join(root, `${++made}.db`);
    this.record = `${path}#ses_1`;
    this.#db = new Database(path);
    this.#db.run("PRAGMA synchronous = OFF");
    if (version === "1") {
      this.#db.run("CREATE TABLE session (id TEXT, revert TEXT, directory TEXT, parent_id TEXT, title TEXT, time_updated INTEGER)");
      this.#db.run("CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT)");
      this.#db.run("CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, time_created INTEGER, data TEXT)");
      this.#db.run("INSERT INTO session VALUES ('ses_1', NULL, '/shop', NULL, NULL, 7)");
      return;
    }
    this.#db.run("CREATE TABLE session_v2 (id TEXT, revert TEXT, directory TEXT, parent_id TEXT)");
    this.#db.run("CREATE TABLE session_message (id TEXT, session_id TEXT, type TEXT, seq INTEGER, data TEXT)");
    this.#db.run("INSERT INTO session_v2 VALUES ('ses_1', NULL, '/shop', NULL)");
    if (version !== "2.4") return;
    this.#db.run("CREATE TABLE session_part (session_id TEXT, message_id TEXT, ordinal INTEGER, data TEXT)");
    this.#db.run("CREATE TABLE blob (hash TEXT PRIMARY KEY, mime TEXT NOT NULL, bytes INTEGER NOT NULL, width INTEGER, height INTEGER, data BLOB NOT NULL, time_created INTEGER NOT NULL)");
    this.#db.run("CREATE TABLE blob_ref (session_id TEXT NOT NULL, message_id TEXT NOT NULL, hash TEXT NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY (session_id, message_id, hash))");
  }
  /** Another conversation, which that one began, or nobody. */
  begins(id: string, by: string | null): void { this.#db.run(`INSERT INTO ${this.version === "1" ? "session" : "session_v2"} (id, directory, parent_id) VALUES (?, '/shop', ?)`, [id, by]); }
  /** One message; `parts` as the first version has them, which is the others' `content`. */
  add(type: string, data: Json, parts: readonly Json[] = [], to = "ses_1"): void {
    const seq = ++this.#seq, id = `msg_${String(seq).padStart(4, "0")}`, time = { created: seq * 1_000, ...type === "assistant" && { completed: seq * 1_000 + 500 } };
    if (this.version === "1") {
      this.#db.run("INSERT INTO message VALUES (?, ?, ?, ?)", [id, to, seq * 1_000, JSON.stringify({ role: type, time, ...data })]);
      for (const [n, part] of parts.entries()) this.#db.run("INSERT INTO part VALUES (?, ?, ?, ?)", [`prt_${id}_${n}`, id, seq * 1_000 + n, JSON.stringify(part)]);
      return;
    }
    const apart = this.version === "2.4" && type === "assistant";
    this.#db.run("INSERT INTO session_message VALUES (?, ?, ?, ?, ?)", [id, to, type, seq, JSON.stringify({ time, ...data, ...type === "assistant" && !apart && { content: parts } })]);
    if (apart) for (const [n, part] of parts.entries()) this.#db.run("INSERT INTO session_part VALUES ('ses_1', ?, ?, ?)", [id, n, JSON.stringify(part)]);
    for (const [, hash] of JSON.stringify([data, parts]).matchAll(/media:([\da-f]{64})/g)) {
      this.#db.run("INSERT OR IGNORE INTO blob VALUES (?, 'image/png', ?, 1, 1, ?, 1)", [hash!, PNG.length, PNG]);
      // one that belongs to somebody else's conversation is none of this one
      this.#db.run("INSERT OR IGNORE INTO blob_ref VALUES (?, ?, ?, 1)", [hash!.startsWith("0") ? "ses_2" : "ses_1", id, hash!]);
    }
  }
  [Symbol.dispose](): void { this.#db.close(); }
}
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");

const words = fc.oneof(fc.string({ minLength: 1, maxLength: 40 }), fc.constantFrom("Look at `a.ts`:\n\n```ts\nlet a\n```", "빌드해 줘", "Base directory for this skill: none")).map((text) => text.trim()).filter(Boolean);
const command = fc.stringMatching(/^[a-z]{1,8} [a-z]{1,8}$/);
/** Something that goes along with a message or an answer, and whether a chat can draw it. */
const file = fc.record({ name: fc.stringMatching(/^[a-z]{1,8}\.[a-z]{3}$/), mime: fc.constantFrom("image/png", "image/svg+xml", "application/pdf"), /** It stands in the store by what its bytes add up to, "0" if that is somebody else's. */ kept: fc.constantFrom(undefined, "0", "a") });
type File = typeof file extends fc.Arbitrary<infer Of> ? Of : never;
const drawn = (version: Version) => ({ mime, kept }: File): boolean => mime === "image/png" && !(version === "2.4" && kept === "0");
const uriOf = (version: Version, { mime, kept }: File): string => version === "2.4" && kept ? `media:${kept.repeat(64)}` : `data:${mime};base64,${PNG.toString("base64")}`;
const model = fc.option(fc.record({ provider: fc.constantFrom("anthropic", "opencode-go"), id: fc.constantFrom("claude-haiku-5-5", "glm-5.3"), variant: fc.constantFrom("default", "high", undefined) }), { nil: undefined });

const does = fc.oneof(
  fc.record({ kind: fc.constant("asks" as const), text: words, files: fc.array(file, { maxLength: 3 }) }),
  fc.record({ kind: fc.constant("answers" as const), model, thinks: fc.option(words, { nil: undefined }), says: fc.option(words, { nil: undefined }), calls: fc.array(fc.record({ command, status: fc.constantFrom("completed", "error"), said: words, files: fc.array(file, { maxLength: 2 }) }), { maxLength: 2 }), error: fc.constantFrom(undefined, "aborted", "Rate limit reached") }),
  fc.record({ kind: fc.constant("sums up" as const), text: words }),
  // what only the second version writes down
  fc.record({ kind: fc.constant("runs" as const), command, printed: words }),
  fc.record({ kind: fc.constant("hears" as const), of: words, came: words, state: fc.constantFrom("completed", "error", "cancelled") }),
  fc.record({ kind: fc.constant("switches" as const), model: model.filter((model) => model !== undefined) }),
);
const seenIn = (entries: readonly Entry[]): unknown[][] => entries.map((entry) => entry.type === "tool" ? ["tool", entry.summary, entry.ok, entry.pictures ?? 0]
  : entry.type === "note" ? [entry.of ?? "note", entry.text, entry.title, entry.failed ? "failed" : entry.ended ?? "well"] : entry.type === "user" ? ["user", entry.text, entry.files, entry.pictures ?? 0] : entry.type === "files" ? ["files"] : [entry.type, entry.text]);

it("shows all that OpenCode wrote down, by its kind and in its order, with the pictures of a message and of a tool, and names the model that answered last, in the stores of all its versions (#543, #4609)", async () => {
  await fc.assert(fc.asyncProperty(fc.constantFrom<Version>("1", "2", "2.4"), fc.array(does, { minLength: 1, maxLength: 8 }), async (version, all) => {
    using store = new Store(version);
    const isDrawn = drawn(version), seen: unknown[][] = [];
    let last: { id: string; name: string; effort: string | null } | undefined;
    const runs = (model: { provider: string; id: string; variant?: string | undefined } | undefined): Json => { if (model) last = { id: `${model.provider}/${model.id}`, name: model.id, effort: version !== "1" && model.variant === "high" ? "high" : null }; return !model ? {} : version === "1" ? { modelID: model.id, providerID: model.provider } : { model: { id: model.id, providerID: model.provider, ...model.variant && { variant: model.variant } } }; };
    for (const one of all) switch (one.kind) {
      case "asks": {
        const given = one.files.map((file) => ({ mime: file.mime, name: file.name, filename: file.name, uri: uriOf(version, file), url: uriOf(version, file) }));
        store.add("user", version === "1" ? {} : { text: one.text, files: given }, [{ type: "text", text: one.text }, ...given.map((file) => ({ type: "file", ...file }))]);
        seen.push(["user", one.text, one.files.filter((file) => !isDrawn(file)).map(({ name }) => name), one.files.filter(isDrawn).length]);
        break;
      }
      case "answers": {
        const calls = one.calls.map(({ command, status, said, files }, n): Json => {
          const given = files.map((file) => ({ type: "file", mime: file.mime, uri: uriOf(version, file), url: uriOf(version, file) }));
          return version === "1" ? { type: "tool", callID: `c${n}`, tool: "bash", state: { status, input: { command }, output: said, attachments: given, ...status === "error" && { error: said } } }
            : { type: "tool", id: `c${n}`, name: "shell", state: { status, input: { command }, content: [{ type: "text", text: said }, ...given], ...status === "error" && { error: { message: said } } } };
        });
        store.add("assistant", { ...runs(one.model), finish: "stop", ...one.error && { error: version === "1" ? { name: one.error === "aborted" ? "MessageAbortedError" : "APIError", data: { message: one.error } } : { type: one.error === "aborted" ? "aborted" : "error", message: one.error } } },
          [...one.thinks ? [{ type: "reasoning", text: one.thinks }] : [], ...calls, ...one.says ? [{ type: "text", text: one.says }] : []]);
        seen.push(...one.thinks ? [["thinking", one.thinks]] : [], ...one.calls.map(({ command, status, files }) => ["tool", command, status === "completed", status === "completed" ? files.filter(isDrawn).length : 0]), ...one.says ? [["text", one.says]] : [], ...one.error ? [one.error === "aborted" ? ["stop", "Interrupted", undefined, "well"] : ["note", one.error, undefined, "failed"]] : []);
        break;
      }
      case "sums up":
        store.add(version === "1" ? "assistant" : "compaction", version === "1" ? { summary: true } : { summary: one.text, status: "completed" }, [{ type: "text", text: one.text }]);
        seen.push(["summary", one.text, undefined, "well"]);
        break;
      case "runs":
        if (version === "1") break;
        store.add("shell", { command: one.command, output: { output: one.printed } });
        seen.push(["user", `! ${one.command}`, [], 0], ["output", one.printed, undefined, "well"]);
        break;
      case "hears":
        if (version === "1") break;
        store.add("synthetic", { description: one.of, text: `<subagent id="1">\n${one.came}\n</subagent>`, metadata: { source: "subagent", childID: "ses_9", state: one.state } });
        seen.push(["task", one.came, one.of, one.state === "completed" ? "well" : one.state === "error" ? "failed" : "cancelled"]);
        break;
      case "switches": if (version !== "1") store.add("model-switched", runs(one.model));
    }
    const { entries, runs: now } = (await records.read(store.record, { files: true }))!;
    expect(seenIn(entries)).toEqual(seen);
    for (const entry of entries) if ("pictures" in entry && entry.pictures) for (let n = 0; n < entry.pictures; n++) expect(await records.picture!(store.record, entry.id, n)).toEqual({ type: "image/png", data: PNG.toString("base64") });
    expect<unknown>(now && { ...now.model, effort: now.effort ?? null }).toEqual(last);
  }), { numRuns: 100, examples: [
    ["2.4", [{ kind: "asks", text: "What is this?", files: [{ name: "cart.png", mime: "image/png", kept: "a" }] }, { kind: "answers", model: { provider: "anthropic", id: "claude-haiku-5-5", variant: "high" }, thinks: undefined, says: "A cart", calls: [], error: undefined }]],
  ] });
});

it("names each conversation that came of this one, however far down, while the last answer in it is written, whatever stands behind that (#8957)", async () => {
  // which of those before it began it, if one did, whether each of its answers is over, and how many rows of other kinds came since
  const one = fc.record({ by: fc.nat({ max: 8 }), answers: fc.array(fc.boolean(), { maxLength: 2 }), since: fc.nat({ max: 5 }) });
  await fc.assert(fc.asyncProperty(fc.constantFrom<Version>("1", "2", "2.4"), fc.array(one, { minLength: 1, maxLength: 8 }), async (version, all) => {
    using store = new Store(version);
    const nameOf = (n: number): string => `ses_${n}`, came = new Set([1]), open: string[] = [], [path] = store.record.split("#");
    for (const [i, { by, answers, since }] of all.entries()) {
      const n = i + 2, from = by % n;
      store.begins(nameOf(n), from === 0 ? null : nameOf(from));
      for (const isOver of answers) store.add("assistant", isOver ? {} : { time: { created: 1 } }, [], nameOf(n));
      for (let at = 0; at < since; at++) store.add(version === "1" ? "user" : ["model-switched", "agent-switched", "shell", "user"][at % 4]!, {}, [], nameOf(n));
      if (came.has(from)) { came.add(n); if (answers.at(-1) === false) open.push(`${path}#${nameOf(n)}`); }
    }
    expect((await records.family!(store.record)).sort()).toEqual(open.sort());
    // one that another began has nobody's requests in its terminal but its own
    for (const n of came) if (n > 1) expect(await records.family!(`${path}#${nameOf(n)}`)).toEqual([]);
  }), { numRuns: 100, examples: [["2.4", [{ by: 1, answers: [false], since: 3 }]], ["1", [{ by: 1, answers: [true], since: 0 }, { by: 2, answers: [true, false], since: 0 }]]] });
});

it("shows a skill that somebody called as they typed it, and not as all that the model was given for it (#8886)", async () => {
  const part = fc.stringMatching(/^[a-z\d]{1,6}$/), folder = fc.tuple(fc.constantFrom("/tmp/a b/", "C:\\Users\\me\\"), fc.array(part, { minLength: 1, maxLength: 3 })).map(([at, name]): [string, string] => [`${at}skills${at.at(-1)}${name.join("-")}`, name.join("-")]);
  await fc.assert(fc.asyncProperty(fc.constantFrom<Version>("1", "2"), folder, words, fc.option(words, { nil: undefined }), async (version, [at, name], body, typed) => {
    using store = new Store(version);
    const text = `${body}\n\n\nBase directory for this skill: ${at}\nRelative paths in this skill (e.g., scripts/, references/) are relative to this base directory.\n\n${typed ?? ""}`;
    store.add("user", version === "1" ? {} : { text }, [{ type: "text", text }]);
    const { entries } = (await records.read(store.record))!;
    expect(entries).toMatchObject([{ type: "user", text: typed ? `/${name} ${typed}` : `/${name}` }]);
    // a command says nothing of what a conversation is about
    expect(await records.first!(store.record)).toBeNull();
  }), { numRuns: 100, examples: [["1", ["/tmp/probe/.opencode/skills/probe-skill", "probe-skill"], "Reply with the single word PROBED.", "hello"]] });
});
