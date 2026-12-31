import { type Agent, option } from "../agent.ts";
import { turnOn } from "../screen.ts";
import { commands, hasRow } from "./commands.ts";
import { models, runs as runsNow } from "./models.ts";
import { records } from "./records.ts";
import { covers, input, leaves, press, question, queued, steady, stop, takes, typed, unsaid, WORKS, written } from "./screen.ts";

/** "◇  Ready (shop)", in front of it what it does, and behind a long word on that no folder; "Gemini CLI (shop)" where somebody turned that off. */
const DOES = { "◇": "idle", "✋": "blocked", "✦": "working", "⏲": "working" } as const;
export const says = (title: string): "working" | "blocked" | "idle" | "unknown" | undefined =>
  /^Gemini CLI \(.*\)\s*$/.test(title) ? "unknown" : DOES[/^([◇✋✦⏲])\uFE0F? {1,2}\S.*(?:\)|…)\s*$/u.exec(title)?.[1] as keyof typeof DOES];

/** As Gemini itself writes one behind an `@`. For a file outside of its folder it asks first, and its model may read none there. */
const names = (path: string): string => process.platform === "win32" ? `@${/[\s&()[\]{}^=;!'+,`~%$@#]/.test(path) ? `"${path}"` : path}` : `@${path.replace(/[\s()[\]{};|*?$`'"#&<>!~\\]/g, "\\$&")}`;

export const gemini: Agent = {
  id: "gemini", name: "Gemini CLI", program: /\/@google\/gemini-cli\//, says,
  start: ({ model, resume }) => ["gemini", ...model ? ["--model", model] : [], ...resume ? ["--resume", resume] : []],
  // no `first`: what stands behind `--prompt-interactive` it sends before anybody has said that the folder is to be trusted, and once more after that
  permissions: option("--approval-mode", "default", "auto_edit", "yolo", "plan"),
  // only a "!" that is pressed by itself in an empty line runs what follows: pasted with the words, that and each other first sign is a message
  // an Enter within 40 ms of a paste is a new line
  shell: "", entersAfter: 100, names, question, press, input, written, typed, unsaid, stop, queued, leaves, commands, takes, hasRow, records, models, runs: runsNow,
  turn: turnOn(WORKS, /^ℹ Request cancelled\.$/, covers), steady, staysAtWork: true,
  // the title tells only what it does
  topic: () => undefined,
};
