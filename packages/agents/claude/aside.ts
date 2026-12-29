import { basename } from "node:path";
import type { Aside } from "../agent.ts";
import { inHome } from "../homes.ts";
import { jsonOf } from "../models.ts";
import { homeOf } from "./records.ts";

/** The folder the conversation began in. */
const began = async (record: string): Promise<string | undefined> =>
  (await Bun.file(record).slice(0, 512 * 1024).text()).split("\n").map(jsonOf(({ cwd }) => typeof cwd === "string" && cwd ? cwd : undefined)).find(Boolean);

export const aside: Aside = {
  copies: true,
  run: async (record, folder, words, _, processes) => ({
    argv: ["claude", "-p", "--resume", basename(record, ".jsonl"), "--fork-session", "--no-session-persistence", "--output-format", "json", "--tools", "Read,Grep,Glob", "--strict-mcp-config", "--settings", '{"disableAllHooks":true}'], input: words,
    // it finds a conversation only in the folder that began in, wherever the pane has gone since
    folder: await began(record) ?? folder,
    // what it was asked here is nothing to remember for the next conversation
    env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1", ...inHome(await homeOf(processes, record), "CLAUDE_CONFIG_DIR", /^(?:ANTHROPIC_|CLAUDE_CODE_(?:USE|OAUTH)_)/) },
  }),
  read: jsonOf(({ type, is_error: failed, result }) => type !== "result" ? undefined : failed || typeof result !== "string" ? { failed: true as const } : { text: result }),
};
