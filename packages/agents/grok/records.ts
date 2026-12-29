import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { Records } from "../agent.ts";
import { beside, type Json, jsonlRecords, patched, shortenedBy, type Told } from "../jsonl.ts";

const HOME = process.env["GROK_HOME"] || join(homedir(), ".grok");

/** Windows takes the same letter in either case for one. */
const same = (a: string, b: string): boolean => process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;

/** The conversation Grok says this process is in, then the one herdr or its command names, then the newest of its folder. */
const of: Records["of"] = async ({ folder, processes, session, past }) => {
  const open: Json[] = await beside(join(HOME, "active_sessions.json")).then(JSON.parse).catch(() => []);
  const names = [
    ...processes.flatMap(({ pid }) => open.filter((own) => own["pid"] === pid).sort((a, b) => Date.parse(b["opened_at"]) - Date.parse(a["opened_at"])).map((own) => String(own["session_id"]))), session,
    ...processes.flatMap(({ argv }) => argv.filter((_, at) => /^(?:-r|--resume|-s|--session-id)$/.test(argv[at - 1] ?? ""))),
  ];
  const sessions = join(HOME, "sessions");
  const found = await Promise.all((await readdir(sessions).catch(() => [])).map(async (group) => {
    // a long folder's group has a short name, and the folder in a file; where that is missing only the conversations tell it
    const whole = /^(?:%2F|[a-z]%3A)/i.test(group);
    const here = whole ? same(group, encodeURIComponent(folder)) : await beside(join(sessions, group, ".cwd")).then((cwd) => cwd.trim() === folder, () => past === true);
    const ids = await readdir(join(sessions, group)).catch(() => []);
    return await Promise.all(ids.filter((id) => here || names.includes(id)).map(async (id) => {
      const path = join(sessions, group, id, "updates.jsonl");
      return await stat(path).then(({ mtimeMs }) => [{ path, mtimeMs }], () => []);
    }));
  }));
  const rank = (path: string): number => { const at = names.indexOf(basename(dirname(path))); return at < 0 ? names.length : at; };
  return found.flat(2).sort((a, b) => rank(a.path) - rank(b.path) || b.mtimeMs - a.mtimeMs).slice(0, past ? 100 : 20).map(({ path }) => path);
};

/** What an update says to a person. */
function tell(line: Json): Told[] {
  const { update, _meta: meta } = line["params"] as { update: Json; _meta?: Json };
  const at: number | null = meta?.["agentTimestampMs"] ?? (line["timestamp"] * 1000 || null);
  const text = (type: "text" | "thinking", words: unknown): Told[] => typeof words === "string" && words.trim() ? [{ type, at, text: words.trim() }] : [];
  switch (update["sessionUpdate"]) {
    case "user_message_chunk": {
      const words = textOf([update["content"]]).trim();
      return words && !update["_meta"]?.hideFromScrollback ? [{ type: "user", at, text: words, files: [] }] : [];
    }
    case "agent_message_chunk": return text("text", update["content"].text);
    case "agent_thought_chunk": return text("thinking", update["content"].text);
    case "tool_call": return [{ type: "call", at, call: update["toolCallId"], name: update["_meta"]?.["x.ai/tool"]?.name ?? update["title"], input: update["rawInput"] ?? {}, edits: update["kind"] === "edit" || /replace|write|edit|create/.test(update["_meta"]?.["x.ai/tool"]?.name) ? [update["rawInput"]?.file_path] : [] }];
    case "tool_call_update": {
      const { status, content, rawOutput: raw } = update;
      if (status !== "completed" && status !== "failed") return [];
      return [{
        type: "answer", call: update["toolCallId"], ok: status === "completed" && !raw?.exit_code,
        text: textOf((content ?? []).flatMap((block: Json) => block["content"] ?? [])) || String(raw?.Content?.content ?? raw?.EditsApplied?.tool_output_for_prompt ?? ""),
        edits: editedBy(content ?? [], raw?.EditsApplied ?? {}),
      }];
    }
    // what the model's service answered in the place of a reply
    case "retry_state": return update["type"] === "failed" && typeof update["message"] === "string" && update["message"] ? [{ type: "note", at, text: update["message"].trim(), failed: true }] : [];
    case "turn_completed": return [...update["stop_reason"] === "cancelled" ? [{ type: "note" as const, at, text: "Turn cancelled", of: "stop" as const }] : [], { type: "over" }];
    case "auto_compact_completed": return [{ type: "note", at, text: String(update["summary_preview"] ?? "").trim(), of: "summary", ...shortenedBy(update["tokens_before"], update["tokens_after"]) }];
    default: return [];
  }
}

/** Where nothing was before, there was no file, unless it says that it was one. */
const editedBy = (content: readonly Json[], { absolute_path: whole, tool_output_for_prompt: said }: Json): unknown[] | undefined => {
  const diffs = content.filter((block) => block["type"] === "diff");
  if (diffs.length === 0) return whole ? [whole] : undefined;
  return diffs.flatMap(({ path, oldText }) => patched(oldText || /has been updated/.test(said) ? "update" : "add", diffs.length === 1 && whole ? whole : path));
};

const textOf = (blocks: readonly Json[]): string => blocks.map((block) => block["type"] === "text" ? block["text"] : `[${block["type"]}]`).join("\n");

export const records = jsonlRecords({
  of, tell,
  async about(record) {
    const { info, generated_title: title } = JSON.parse(await beside(join(dirname(record), "summary.json"))) as Json;
    return { resume: info.id, folder: info.cwd, title };
  },
  place: ({ params }) => {
    const { update } = params;
    if (update.sessionUpdate === "rewind_marker") return { without: String(update.target_prompt_index) };
    return update.sessionUpdate === "user_message_chunk" ? { id: String(update._meta.promptIndex), parent: null, prompt: false } : null;
  },
});
