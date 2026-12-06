import type { ConversationPart } from "../../shared/protocol.ts";
import { patchText } from "../../shared/patch.ts";
import { lineDiff } from "./diff.ts";
import { isTodoTool } from "./todos.ts";
import { toolVerbKind } from "./toolVerbs.ts";
import type { ToolPart } from "./workBlocks.ts";

export type ToolIconKind = "read" | "search" | "edit" | "write" | "run" | "web" | "task" | "todo" | "tool";

export interface DiffStats {
  added: number;
  removed: number;
}

export interface TurnChangedFile {
  path: string;
  action: "edit" | "write" | "delete";
  added: number;
  removed: number;
  hasStats: boolean;
}

export function toolIconKind(name: string, input = ""): ToolIconKind {
  if (isTodoTool(name)) return "todo";
  const verb = toolVerbKind(name, input);
  if (verb !== null) return verb;
  const lower = name.toLowerCase();
  if (/^(grep|glob|find|search|ripgrep|rg|ls|list|list_dir|find_by_name|grep_search)$/.test(lower)) return "search";
  if (/^(read|read_file|view_file|cat|open_file)$/.test(lower)) return "read";
  if (/^(edit|edit_file|multiedit|multi_replace_file_content|replace_file_content|patch|apply_patch|notebookedit)$/.test(lower)) return "edit";
  if (/^(write|write_file|write_to_file|create_file)$/.test(lower)) return "write";
  if (/^(bash|exec|exec_command|shell|shell_command|local_shell|run|run_command|terminal)$/.test(lower)) return "run";
  if (/^(webfetch|websearch|web_fetch|web_search|search_web|fetch|read_url_content|browser)/.test(lower)) return "web";
  if (/^(task|agent|subagent|invoke_subagent|dispatch_agent)$/.test(lower)) return "task";
  return "tool";
}

function diffPairStats(before: string, after: string): DiffStats {
  let added = 0;
  let removed = 0;
  for (const line of lineDiff(before, after)) {
    if (line.kind === "add") added += 1;
    else if (line.kind === "del") removed += 1;
  }
  return { added, removed };
}

interface PatchFileEntry {
  path: string;
  from?: string;
  action: "edit" | "write" | "delete";
  added: number;
  removed: number;
}

function parsePatchEntries(patch: string): PatchFileEntry[] {
  const entries: PatchFileEntry[] = [];
  for (const line of patch.split("\n")) {
    const header = /^\*\*\* (Update|Add|Delete) File: (.+)$/.exec(line);
    if (header !== null) {
      const action = header[1] === "Add" ? "write" : header[1] === "Delete" ? "delete" : "edit";
      entries.push({ path: header[2]!.trim(), action, added: 0, removed: 0 });
      continue;
    }
    const move = /^\*\*\* Move to: (.+)$/.exec(line);
    if (move !== null) {
      const current = entries.at(-1);
      const dest = move[1]!.trim();
      if (current && dest) {
        current.from ??= current.path;
        current.path = dest;
      }
      continue;
    }
    if (/^\*\*\* (Begin|End) Patch/.test(line) || line.startsWith("*** End of File")) continue;
    const current = entries.at(-1);
    if (!current) continue;
    if (line.startsWith("+")) current.added += 1;
    else if (line.startsWith("-")) current.removed += 1;
  }
  return entries;
}

function parseJsonObject(input: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(input);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function countContentLines(content: string): number {
  if (content.length === 0) return 0;
  const trimmed = content.endsWith("\n") ? content.slice(0, -1) : content;
  return trimmed.length === 0 ? 0 : trimmed.split("\n").length;
}

export function toolDiffStats(part: Pick<ToolPart, "name" | "input" | "edits">): DiffStats | null {
  if (part.edits && part.edits.length > 0) {
    let added = 0;
    let removed = 0;
    for (const edit of part.edits) {
      const stats = diffPairStats(edit.before, edit.after);
      added += stats.added;
      removed += stats.removed;
    }
    return added > 0 || removed > 0 ? { added, removed } : null;
  }
  const patch = patchText(part.input);
  if (patch !== null) {
    let added = 0;
    let removed = 0;
    for (const entry of parsePatchEntries(patch)) {
      added += entry.added;
      removed += entry.removed;
    }
    return added > 0 || removed > 0 ? { added, removed } : null;
  }
  const parsed = parseJsonObject(part.input);
  if (parsed === null) return null;
  const str = (key: string): string | undefined => typeof parsed[key] === "string" ? parsed[key] : undefined;
  const oldString = str("old_string") ?? (str("Replacement") !== undefined ? str("Target") : undefined);
  const newString = str("new_string") ?? (str("Target") !== undefined ? str("Replacement") : undefined);
  if (oldString !== undefined || newString !== undefined) {
    const stats = diffPairStats(oldString ?? "", newString ?? "");
    return stats.added > 0 || stats.removed > 0 ? stats : null;
  }
  if (Array.isArray(parsed["edits"]) && parsed["edits"].every((item) => item !== null && typeof item === "object")) {
    let added = 0;
    let removed = 0;
    for (const item of parsed["edits"] as Array<Record<string, unknown>>) {
      const before = typeof item["old_string"] === "string" ? item["old_string"] : typeof item["Target"] === "string" ? item["Target"] : "";
      const after = typeof item["new_string"] === "string" ? item["new_string"] : typeof item["Replacement"] === "string" ? item["Replacement"] : "";
      const stats = diffPairStats(before, after);
      added += stats.added;
      removed += stats.removed;
    }
    return added > 0 || removed > 0 ? { added, removed } : null;
  }
  const kind = toolIconKind(part.name, part.input);
  if (kind === "write") {
    const content = str("content") ?? str("Content");
    if (content !== undefined) {
      const added = countContentLines(content);
      return added > 0 ? { added, removed: 0 } : null;
    }
  }
  return null;
}

export function turnChangedFiles(parts: readonly ConversationPart[]): TurnChangedFile[] {
  const byPath = new Map<string, TurnChangedFile>();
  const record = (path: string, action: "edit" | "write" | "delete", stats: DiffStats | null): void => {
    const trimmed = path.trim();
    if (!trimmed) return;
    const existing = byPath.get(trimmed);
    if (existing) {
      if (action === "delete") existing.action = "delete";
      if (stats !== null) {
        existing.added += stats.added;
        existing.removed += stats.removed;
        existing.hasStats = true;
      }
      return;
    }
    byPath.set(trimmed, {
      path: trimmed,
      action,
      added: stats?.added ?? 0,
      removed: stats?.removed ?? 0,
      hasStats: stats !== null,
    });
  };

  for (const part of parts) {
    if (part.kind !== "tool" || part.error === true) continue;
    if (part.edits && part.edits.length > 0) {
      for (const edit of part.edits) {
        const stats = diffPairStats(edit.before, edit.after);
        record(edit.path, edit.before.length === 0 ? "write" : "edit", stats.added > 0 || stats.removed > 0 ? stats : null);
      }
      continue;
    }
    const patch = patchText(part.input);
    if (patch !== null) {
      for (const entry of parsePatchEntries(patch)) {
        if (entry.from !== undefined && entry.from !== entry.path) {
          const prior = byPath.get(entry.from);
          if (prior !== undefined) {
            byPath.delete(entry.from);
            record(entry.path, prior.action, prior.hasStats ? { added: prior.added, removed: prior.removed } : null);
          }
        }
        record(entry.path, entry.action, entry.added > 0 || entry.removed > 0 ? { added: entry.added, removed: entry.removed } : null);
      }
      continue;
    }
    const kind = toolIconKind(part.name, part.input);
    if (kind !== "edit" && kind !== "write") continue;
    const parsed = parseJsonObject(part.input);
    const str = (key: string): string | undefined => parsed !== null && typeof parsed[key] === "string" ? parsed[key] : undefined;
    const filePath = str("file_path") ?? str("notebook_path") ?? str("path") ?? str("Path") ?? str("AbsolutePath") ?? str("TargetFile") ?? (part.summary.trim() || undefined);
    if (filePath !== undefined) {
      record(filePath, kind === "write" ? "write" : "edit", toolDiffStats(part));
    }
  }

  return [...byPath.values()];
}

export function splitDisplayPath(label: string): { dir: string; base: string } {
  const slash = Math.max(label.lastIndexOf("/"), label.lastIndexOf("\\"));
  if (slash < 0 || slash === label.length - 1) return { dir: "", base: label };
  return { dir: label.slice(0, slash + 1), base: label.slice(slash + 1) };
}

export function activeWorkStep(parts: readonly ConversationPart[]): ToolPart | null {
  let latest: ToolPart | null = null;
  for (const part of parts) {
    if (part.kind !== "tool" || part.skill) continue;
    if (part.state === "pending") return part;
    latest = part;
  }
  return latest;
}

export function formatCompactCount(value: number): string {
  if (value < 1000) return String(value);
  if (value < 999_500) {
    const k = value / 1000;
    return `${k < 10 ? k.toFixed(1).replace(/\.0$/, "") : Math.round(k)}k`;
  }
  const m = value / 1_000_000;
  return `${m < 10 ? m.toFixed(1).replace(/\.0$/, "") : Math.round(m)}m`;
}

