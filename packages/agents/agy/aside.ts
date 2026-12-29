import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { Aside } from "../agent.ts";
import { run } from "../homes.ts";
import { jsonOf } from "../models.ts";
import { BESIDE, brain } from "./records.ts";

/** Refused whatever the person's own settings allow. One that does not know `--settings` yet does not start. */
const READS = JSON.stringify({ permissions: { deny: ["command", "write_file", "mcp", "execute_url", "download_url"].map((act) => `${act}(*)`) } });

/** It has no copy to give, and its own `/btw` leaves a card open in the terminal: another conversation is asked, and taken away. */
export const aside: Aside = {
  // on a server that others share, it would go on after its end here
  run: (_, folder, words) => ({ argv: ["agy", "--input-format", "stream-json", "--output-format", "stream-json", "--disable-slash-commands", "--no-server", "--settings", READS], input: `${JSON.stringify({ event: "user", message: { content: `${BESIDE}\n${words}` } })}\n`, folder }),
  read: jsonOf(({ event, conversation_id: left, result }) =>
    event === "init" ? typeof left === "string" && /^[\da-f-]{36}$/.test(left) ? { left } : undefined
      : event !== "result" ? undefined : result.status === "SUCCESS" && typeof result.response === "string" ? { text: result.response as string } : { failed: true as const }),
  // its command leaves the folder there, which is ours whether that worked or not
  clear: async (left, signal) => {
    for (let tries = 0; tries < 3 && !signal.aborted; tries++) if (await run(["agy", "conversations", "clean", "-y", left], 10_000, { signal }) !== null) break;
    await rm(join(brain(), left), { recursive: true, force: true });
  },
};
