import { basename, join } from "node:path";
import * as z from "zod/mini";
import { GOES } from "./codex-goes.ts";
import { LOOKS } from "./collie-looks.ts";
import { HAND_ON, TOOL, Work } from "./hands.ts";
import { aboutFile, ALIKE } from "./speaks-claude.ts";
import { type Heard, quoted, type Speaks, type Voice } from "./speaks.ts";

/** What of its own it may not have: Ovis gives it tools instead, which are asked for as those of any other agent. A name that a version does not know is passed over. */
const OFF = ["shell_tool", "unified_exec", "view_image", "multi_agent", "multi_agent_v2", "goals", "apps", "plugins", "hooks", "image_generation", "browser_use", "computer_use", "memories", "code_mode", "code_mode_only", "code_mode_host", "sleep_tool", "tool_suggest", "model_catalog_lookup"];
/** Which tools a model gets stands in its own entry of the catalog, for most of them beside all of `OFF`. */
const BARE = [[`"tool_mode": *"[^"]*"`, `"tool_mode":"direct"`], [`"multi_agent_version": *"[^"]*"`, `"multi_agent_version":null`], [`"shell_type": *"[^"]*"`, `"shell_type":"disabled"`], [`"apply_patch_tool_type": *"[^"]*"`, `"apply_patch_tool_type":null`], [`"supports_search_tool": *true`, `"supports_search_tool":false`], [`"experimental_supported_tools": *\\[[^]]*\\]`, `"experimental_supported_tools":[]`]] as const;
const AGENTS = `# Collie

You are Collie, who helps the owner of this PC in Ovis. They write to you from a phone or a computer, in a chat that draws Markdown.

- Answer in the language they write in, in plain words, and briefly.
- What you want to know of them you ask in your answer, in words. You have no other way to ask.
- You may read by yourself, with read, list and search, wherever it is not closed to you. Give whole paths. For all else there are write, edit and run, which ask the person for you: begin with them, and do not ask for the same in words. Run no command for what those three can tell.
- Where keys and passwords lie (~/.ssh, .env and the like) you read nothing. Look for no way around that.
${ALIKE}`;
/** It asks the person with this one: it is told to do that in words. */
const ASKS = "message_user/request_user_input", ASKS_BY = "item/tool/requestUserInput";
const PROFILE = "collie", COUNTS = "ovis_looks";
/** What Ovis gives it, in the words of `app-server`. Both threads have them, so that a tool of its own that is called the same is counted as one too many. */
const TOOLS = [...LOOKS, {
  name: "run", description: "Runs a command in a shell, in your folder, as the person would. They are asked first, unless they have chosen that they need not be. It tells what the command said once that has ended, and what it leaves running in the background is ended with it.",
  inputSchema: { type: "object", additionalProperties: false, required: ["command", "why"], properties: { command: { type: "string" }, why: { type: "string", description: "What it is for, in a few words of the person's language" }, seconds: { type: "integer", description: "So long it may take at most, 120 without it, up to 3600" } } },
}, {
  name: "write", description: "Writes a text file, a new one or all of one that is there. The person is asked first, but for MEMORY.md of your folder.",
  inputSchema: { type: "object", additionalProperties: false, required: ["path", "content"], properties: { path: { type: "string", description: "The whole path" }, content: { type: "string" } } },
}, {
  name: "edit", description: "Replaces words in a text file. The person is asked first, but for MEMORY.md of your folder.",
  inputSchema: { type: "object", additionalProperties: false, required: ["path", "old", "new"], properties: { path: { type: "string", description: "The whole path" }, old: { type: "string", description: "Just as it stands there, and so much of it that it stands there once" }, new: { type: "string" }, all: { type: "boolean", description: "Everywhere in the file" } } },
}, TOOL].map((tool) => ({ type: "function", ...tool }));
const file = z.string().check(z.minLength(1), z.maxLength(4_096)), text = z.string().check(z.maxLength(1_000_000));
const ASKED = {
  run: z.pipe(z.strictObject({ command: z.string().check(z.regex(/\S/), z.maxLength(100_000)), why: z.string().check(z.maxLength(1_000)), seconds: z.optional(z.int().check(z.positive())) }), z.transform(({ command, why, seconds }) => ({ tool: "Bash", input: { command, description: why, ...seconds && { timeout: seconds * 1_000 } }, description: why }))),
  write: z.pipe(z.strictObject({ path: file, content: text }), z.transform(({ path, content }) => ({ tool: "Write", input: { file_path: path, content }, description: undefined }))),
  edit: z.pipe(z.strictObject({ path: file, old: text.check(z.minLength(1)), new: text, all: z.optional(z.boolean()) }), z.transform((one) => ({ tool: "Edit", input: { file_path: one.path, old_string: one.old, new_string: one.new, ...one.all && { replace_all: true } }, description: undefined }))),
  hand_on: z.pipe(Work, z.transform((input) => ({ tool: HAND_ON, input, description: undefined }))),
};

/** What of a request to a model says which tools it has: they stand in two places. */
const Offered = z.object({ tools: z.optional(z.array(z.unknown())), input: z.optional(z.array(z.object({ tools: z.optional(z.array(z.unknown())) }))) });
const Tool = z.object({ type: z.optional(z.string()), name: z.optional(z.string()), tools: z.optional(z.array(z.object({ name: z.optional(z.string()) }))) });
export function toolsIn(request: unknown): string[] {
  const { tools = [], input = [] } = Offered.parse(request);
  const all = [...tools, ...input.flatMap((one) => one.tools ?? [])].flatMap((one) => {
    const { type = "?", name, tools: its } = Tool.parse(one);
    return its ? its.map((tool) => `${name}/${tool.name}`) : [name ?? type];
  }).map((name) => name.replace(/^functions\//, ""));
  // two of one name: nobody knows which of them would be called
  return [...all, ...all.filter((name, at) => all.indexOf(name) !== at).map((name) => `${name} twice`)];
}

const Id = z.union([z.string(), z.number()]);
const Line = z.object({
  id: z.optional(Id), method: z.optional(z.string()), error: z.optional(z.object({ message: z.string() })),
  result: z.optional(z.object({ thread: z.optional(z.object({ id: z.string(), path: z.nullish(z.string()) })), turn: z.optional(z.object({ id: z.string() })), model: z.optional(z.string()), approvalPolicy: z.optional(z.unknown()), sandbox: z.optional(z.object({ type: z.string(), networkAccess: z.optional(z.boolean()) })), activePermissionProfile: z.nullish(z.object({ id: z.string() })), config: z.optional(z.object({ mcp_servers: z.nullish(z.record(z.string(), z.unknown())) })) })),
  params: z.optional(z.object({
    threadId: z.optional(z.string()), turnId: z.optional(z.string()), itemId: z.optional(z.string()), delta: z.optional(z.unknown()), turn: z.optional(z.object({ id: z.string() })), item: z.optional(z.object({ type: z.string(), id: z.string() })),
    callId: z.optional(z.string()), tool: z.optional(z.string()), arguments: z.optional(z.unknown()), error: z.optional(z.object({ codexErrorInfo: z.optional(z.unknown()) })),
  })),
});
const Known = z.object({ hello: z.optional(z.string()), thread: z.optional(z.string()), record: z.optional(z.string()), turn: z.optional(z.string()), last: z.optional(z.array(z.string())), look: z.optional(z.string()) });
type Known = z.infer<typeof Known>;

/** A message or an answer that `app-server` is given. The ids begin with a word that says what was asked. */
const ask = (id: string, method: string, params: object): object => ({ id, method, params });
const LOOK = "Answer with nothing.";

/** One thread and the turn that it is in. Beside it there is another one for a moment, in which nothing is said: ./speaks.ts, `counts`. */
class CodexVoice implements Voice {
  #known: Known;
  /** What is said of both threads, while this one starts it. An Ovis that reads the lines of a start again, which another one said, goes on with none of it. */
  #starts: { session: string | null; home: string; told: object; isAsked?: true } | undefined;
  /** The names of the person's servers of tools, until its thread is asked for; and what it was greeted with. */
  #mcp: readonly string[] | undefined; #hello: string | undefined;
  /** It is to end the turn that it does not know yet. */
  #stops: string | undefined;
  constructor(kept: unknown) { this.#known = Known.safeParse(kept).data ?? {}; }
  get kept(): unknown { return this.#known; }

  hello(id: string, start: { session: string | null; home: string; told: object }): readonly object[] {
    this.#starts = start;
    this.#hello = id;
    return [ask(`hello ${id}`, "initialize", { clientInfo: { name: "ovis", title: "Ovis", version: "1" }, capabilities: { experimentalApi: true, requestAttestation: false } }), { method: "initialized" }, ...this.#begins(id)];
  }
  /** Its thread, once it was greeted and the person's own servers of tools are known by their names: those are begun with a thread. */
  #begins(of: string): readonly object[] {
    // once alone: another thread would go on beside the first
    if (!this.#starts || this.#starts.isAsked || !this.#mcp) return [];
    this.#starts.isAsked = true;
    const { session, home, told } = this.#starts, mcp_servers = Object.fromEntries(this.#mcp.map((name) => [name, { enabled: false }]));
    this.#mcp = undefined;
    this.#starts.told = { ...told, mcp_servers };
    const its = { cwd: home, config: this.#starts.told, approvalPolicy: "untrusted", permissions: PROFILE };
    return [session === null ? ask(`thread ${of}`, "thread/start", { ...its, dynamicTools: TOOLS }) : ask(`thread ${of}`, "thread/resume", { ...its, threadId: session, excludeTurns: true })];
  }
  says(text: string): object { return ask(`turn ${crypto.randomUUID()}`, "turn/start", { threadId: this.#known.thread, input: [{ type: "text", text, text_elements: [] }] }); }
  stops(id: string): readonly object[] {
    const { thread, turn } = this.#known;
    if (turn === undefined) this.#stops = id;
    return turn === undefined ? [] : [ask(`stop ${id}`, "turn/interrupt", { threadId: thread, turnId: turn })];
  }
  /** The turn it is in, which somebody may have stopped before it had a name. */
  #in(turn: string | undefined): readonly Heard[] {
    this.#known = { ...this.#known, turn };
    const id = this.#stops;
    if (id === undefined || turn === undefined) return [];
    this.#stops = undefined;
    return this.stops(id).map((line) => ({ is: "wants", line }));
  }
  // it has nothing of its own to ask for: what Ovis does for it is told by `tells`
  answers(id: string): object { return no(JSON.parse(id) as string | number); }
  tells({ call }: { call: string | number }, text: string, isError: boolean): object { return { id: call, result: { success: !isError, contentItems: [{ type: "inputText", text }] } }; }

  hears(line: string): readonly Heard[] {
    // it would pass for a line of Codex's own, of which any part may be missing
    if (line.startsWith('{"type":"ovis"')) {
      const { mcp } = Told.safeParse(JSON.parse(line)).data ?? {};
      if (!mcp) return ovis(line);
      this.#mcp = mcp;
      return this.#hello === undefined ? [] : this.#begins(this.#hello).map((line) => ({ is: "wants", line }));
    }
    let said: z.infer<typeof Line>;
    try { said = Line.parse(JSON.parse(line)); } catch { return []; }
    const { id, method, result, error, params } = said, { thread, look } = this.#known;
    if (method === undefined) return typeof id === "string" ? this.#answered(id, result, error?.message) : [];
    if (id !== undefined && method === "item/tool/call" && thread !== undefined && params?.threadId === thread && params.turnId && params.turnId === this.#known.turn && params.callId && params.tool) return Object.hasOwn(ASKED, params.tool) ? this.#asks(params.tool as keyof typeof ASKED, id, `${params.turnId} ${params.callId}`, params.arguments) : [{ is: "calls", call: { request: `${params.turnId} ${params.callId}`, call: id, use: undefined, tool: params.tool, input: params.arguments } }];
    // what the other thread does is nobody's to hear, but nothing that is asked stays without an answer
    if (id !== undefined) return [{ is: "wants", line: no(id) }, ...method === ASKS_BY || this.#known.turn === undefined ? [] : this.stops(`no ${id}`).map((line): Heard => ({ is: "wants", line }))];
    if (params?.threadId === undefined || params.threadId !== thread || thread === look) return [];
    if (method === "turn/started") return params.turn?.id === undefined || this.#known.last?.includes(params.turn.id) ? [] : [{ is: "begins", session: thread, record: this.#known.record }, ...this.#in(params.turn.id)];
    if (method === "turn/completed") {
      if (params.turn?.id !== this.#known.turn) return [];
      this.#known = { ...this.#known, turn: undefined, last: [...this.#known.last ?? [], ...params.turn?.id === undefined ? [] : [params.turn.id]].slice(-50) };
      this.#stops = undefined;
      return [{ is: "over" }];
    }
    if (method === "item/started" && params.item?.type === "agentMessage") return [{ is: "message", id: params.item.id }, { is: "words" }];
    if (method === "item/agentMessage/delta") return [{ is: "more", text: typeof params.delta === "string" ? params.delta : "" }];
    if (method === "item/completed" && params.item?.type === "agentMessage") return [{ is: "whole" }];
    return method === "error" && params.error?.codexErrorInfo === "unauthorized" ? [{ is: "signedOut" }] : [];
  }

  #asks(tool: keyof typeof ASKED, call: string | number, id: string, input: unknown): readonly Heard[] {
    const given = ASKED[tool].safeParse(input);
    return given.success ? [{ is: "asks", ask: { id, use: undefined, ...given.data, call } }] : [{ is: "wants", line: this.tells({ call }, `This is not how ${tool} is called: see what it takes.`, true) }];
  }

  #answered(id: string, result: z.infer<typeof Line>["result"], error: string | undefined): readonly Heard[] {
    const [what, of = ""] = id.split(" ", 2);
    // whoever is too old for a part of what is asked here says so, and a thread that is not there any more too
    if (error !== undefined && what !== "turn" && what !== "stop") console.error(`Codex does not start as Collie (${what}): ${error}`);
    if (error !== undefined) return what === "turn" ? [{ is: "over" }] : what === "stop" ? [] : [{ is: "why", why: /no rollout found|thread not found/i.test(error) ? "lost" : /experimentalApi|unknown (?:field|variant)|missing field|method not found/i.test(error) ? "too_old" : "failed" }];
    if (what === "thread") {
      const its = result?.thread?.id, { approvalPolicy, sandbox, activePermissionProfile, model } = result ?? {};
      // what it was told and what it does are two things: somebody's own settings may have gone before
      if (!its || !model || approvalPolicy !== "untrusted" || sandbox?.type !== "readOnly" || sandbox.networkAccess !== false || activePermissionProfile?.id !== PROFILE) return [{ is: "why", why: "other_rules" }];
      this.#known = { ...this.#known, hello: of, thread: its, record: result?.thread?.path ?? undefined };
      if (!this.#starts) return [];
      return [{ is: "wants", line: ask(`look ${of}`, "thread/start", { ephemeral: true, model, modelProvider: COUNTS, dynamicTools: TOOLS, config: this.#starts.told, approvalPolicy: "untrusted", permissions: PROFILE, baseInstructions: LOOK, developerInstructions: LOOK }) }];
    }
    if (what === "look" && result?.thread) {
      this.#known = { ...this.#known, look: result.thread.id };
      if (!this.#starts) return [{ is: "heard", id: of }];
      this.#starts = undefined;
      return [{ is: "wants", line: ask(`count ${of}`, "turn/start", { threadId: result.thread.id, input: [{ type: "text", text: LOOK, text_elements: [] }] }) }, { is: "heard", id: of }];
    }
    return what === "turn" && result?.turn ? this.#in(result.turn.id) : [];
  }
}
const no = (id: string | number): object => ({ id, error: { code: -32601, message: "This is not to be had here. Say in words what you want of the person." } });
/** What the script says that starts it. */
const Answered = z.object({ type: z.literal("response_item"), payload: z.object({ type: z.literal("message"), role: z.literal("assistant"), content: z.array(z.object({ text: z.optional(z.string()) })) }) });
/** What `GOES` says. */
export const Told = z.object({ mcp: z.optional(z.array(z.string())), needs: z.optional(z.string()) });
const ovis = (line: string): readonly Heard[] => {
  const why = /^\{"type":"ovis","why":"(\w+)"\}$/.exec(line)?.[1];
  return why === "not_installed" || why === "signed_out" || why === "lacks" || why === "failed" ? [{ is: "why", why }] : [];
};

/** Stands in for the model for a moment, on this PC alone, and tells which tools Codex offers it: no request of `app-server` does. */
function counts(may: readonly string[]): { port: number; found: Promise<string[]>; end: () => void } {
  const { promise, resolve } = Promise.withResolvers<string[]>(), model = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    if (request.method !== "POST" || !new URL(request.url).pathname.endsWith("/responses")) return Response.json({ data: [], models: [] });
    // what nobody can read is no tool that nobody knows, but it is no empty list either
    try { resolve(toolsIn(await request.json()).filter((tool) => !may.includes(tool))); } catch { resolve(["?"]); }
    return Response.json({ error: { message: "Counted" } }, { status: 400 });
  } });
  return { port: model.port!, found: promise, end: () => void model.stop(true) };
}

/** Codex, by its `app-server` with lines of JSON both ways. */
export const CODEX_SPEAKS: Speaks = {
  id: "codex", name: "Codex", places: ["$HOME/.local/bin"], signedIn: `perl -e ${quoted(GOES)}`, isTold: true, reads: ["AGENTS.md", "AGENTS.override.md", "ABOUT.md", "MEMORY.md", ".codex", ".agents"], readsIn: ".", isCounted: true,
  // one that was gone back in has another id behind the first
  // the record may call a message otherwise: the words are those of this turn, which began with the last ones of the person
  hasSaid: (record, _message, text) => record.slice(Math.max(0, record.lastIndexOf('"role":"user"'))).split("\n").some((line) => {
    try { return Answered.parse(line.includes('"assistant"') ? JSON.parse(line) : null).payload.content.some((part) => part.text === text); } catch { return false; }
  }),
  isRecord: (path, session) => basename(path).replace(/(?:_[a-f0-9-]{36})?\.jsonl$/i, "").endsWith(`-${session}`), looks: LOOKS.map(({ name }) => name), runs: true,
  start(_closed, _session, folder) {
    const look = counts([ASKS, ...TOOLS.map(({ name }) => name)]), told = {
      features: Object.fromEntries(OFF.map((name) => [name, false])), web_search: "disabled", default_permissions: PROFILE, model_catalog_json: join(folder, "models.json"),
      // a second wall: had it a tool all the same, that could read nothing and run nothing. Without `:root` what is not named would be open
      permissions: { [PROFILE]: { filesystem: { ":root": "deny", ":minimal": "read" } } },
      model_providers: { [COUNTS]: { name: COUNTS, base_url: `http://127.0.0.1:${look.port}/v1`, wire_api: "responses", request_max_retries: 0, stream_max_retries: 0 } },
    };
    return {
      files: {}, before: `codex debug models 2> /dev/null | sed ${BARE.map(([from, to]) => `-e ${quoted(`s/${from}/${to}/g`)}`).join(" ")} > "$D/models.json"`,
      // its folder stands in its command line, by which it is known for the one that was started here
      with: `app-server -c "log_dir=\\"$D\\""`, told,
      counts: look,
    };
  },
  // it has no tool that reads
  isShut: () => true,
  // it reads this one file at its start, and nothing that is named in it
  home: (about, memory) => ({ "AGENTS.md": [AGENTS, about && aboutFile(about), `# What you wrote down\n\nThis is MEMORY.md of this folder as it was when you were started.\n\n${memory}`].filter(Boolean).join("\n") }),
  isLost: () => false,
  voice: (kept) => new CodexVoice(kept),
};
