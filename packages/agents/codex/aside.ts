import type { Aside } from "../agent.ts";
import { inHome, run } from "../homes.ts";
import { jsonOf } from "../models.ts";
import { homeOf } from "./records.ts";

export const aside: Aside = {
  copies: true,
  run: async (record, folder, words, signal, processes) => {
    const env = inHome(await homeOf(processes, record), "CODEX_HOME", /^(?:OPENAI|CODEX)_/);
    // a server of the person's works outside the sandbox, and only by its name is it left out
    const names = (JSON.parse(await run(["codex", "mcp", "list", "--json"], 10_000, { cwd: folder, env, signal }) ?? "") as { name: string }[]).map(({ name }) => `${JSON.stringify(name)}={enabled=false}`);
    // a rule that allows a command would let it out of the sandbox, and what the person has told at the end of a turn would be handed all of it
    const settings = ['approval_policy="never"', "notify=[]", ...names.length > 0 ? [`mcp_servers={${names.join(",")}}`] : []].flatMap((setting) => ["-c", setting]);
    const thread = /[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}(?=\.jsonl$)/.exec(record)![0];
    return { argv: ["codex", "exec", "--json", "--ephemeral", "--skip-git-repo-check", "--ignore-rules", "-s", "read-only", ...["hooks", "plugins", "apps"].flatMap((feature) => ["--disable", feature]), ...settings, "fork", thread, "-"], input: words, folder, env };
  },
  // `error` is also said of a connection that it then mends
  read: jsonOf(({ type, item }) => type === "turn.failed" ? { failed: true as const } : type === "item.completed" && item.type === "agent_message" && typeof item.text === "string" ? { text: item.text as string } : undefined),
};
