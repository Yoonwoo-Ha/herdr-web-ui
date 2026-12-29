import type { Json } from "./jsonl.ts";

/** What a person reads of a call: what the agent says it is for, else the command, the file or the words it is about. Only of Hermes' own tool it is known that its `code` is a program. */
export const summaryOf = ({ name, input, purpose }: { name: string; input: Json; purpose?: string | undefined }): string =>
  firstLine(purpose) ?? firstLine(input["command"] === undefined && input["prompt"] === undefined ? null : input["description"]) ?? shownOf(input) ?? firstLine(patchedOf(input).join(", ")) ?? firstLine(input["description"]) ?? (name === "execute_code" ? firstLine(input["code"]) : null) ?? name;

/** Whether that is what the agent says it is for. */
export const isSaid = ({ input, purpose }: { input: Json; purpose?: string | undefined }, summary: string): boolean => summary === (firstLine(purpose) ?? firstLine(input["description"]));

/** What the agent's screen shows of a call. */
export const shownOf = (input: Json): string | null =>
  [input["command"], input["file_path"], input["notebook_path"], input["target_file"], input["path"], input["pattern"], input["query"], input["url"], input["target_directory"], input["skill"], input["questions"]?.[0]?.question ?? input["questions"]?.[0]?.title].map(firstLine).find(Boolean) ?? null;
const firstLine = (value: unknown): string | null => typeof value === "string" && value.trim() ? value.trim().split("\n")[0]! : null;

/** The files that a patch names: `*** Update File: a.ts` as Codex and others write it, or `[a.ts#1f]` as Oh My Pi does. */
export const patchedIn = (patch: string): string[] => [...new Set([...patch.matchAll(/^(?:\*\*\* (?:Add|Update|Delete) File: (.+)|\[(.+)#\w+\])$/gm)].map(([, file, other]) => (file ?? other)!.trim()))];
/** Several agents are given nothing but a patch, each by another name. */
const patchedOf = (input: Json): string[] => [input["patchText"], input["patch"], input["input"]].flatMap((patch) => typeof patch === "string" ? patchedIn(patch) : []);
