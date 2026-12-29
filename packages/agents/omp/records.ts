import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { join, sep } from "node:path";
import type { Records } from "../agent.ts";
import { endedOf, type Json, type Told } from "../jsonl.ts";
import { ended, piRecords, tell, timeOf, untagged } from "../pi/records.ts";
import { sides } from "./sides.ts";

/** What omp wakes itself with is written for the model. How each job ended is told of it, with its result, and what another agent wrote. */
function own(line: Json): Told[] {
  const { customType, details }: Json = line["type"] === "custom_message" && line["display"] !== false ? line : {}, at = timeOf(line);
  if (customType === "irc:incoming" && typeof details?.message === "string") return [{ type: "note", at, text: details.message, of: "session", title: String(details.fromLabel ?? details.from) }];
  if (customType !== "async-result" || !Array.isArray(details?.jobs)) return tell(line);
  const jobs = details.jobs as Json[], words = untagged(line).replace(/^(?:Background job .* has completed|\d+ background jobs have completed)\.\s+Resume your work using the results? below\.\s*/, "");
  const heads = jobs.map(({ jobId }) => words.indexOf(`── Job ${jobId}`));
  return jobs.flatMap(({ jobId, label, intent, status = "completed" }, i): Told[] => [
    { type: "note", at, text: resultIn(heads[i]! < 0 ? i === 0 ? words : "" : words.slice(words.indexOf("\n", heads[i]) + 1, heads[i + 1]! < 0 ? undefined : heads[i + 1])), of: "task", title: String(intent ?? label ?? jobId), ...endedOf(status) },
    ended(jobId, status, at),
  ]);
}
/** What came of a job, out of what tells the model about it. */
function resultIn(text: string): string {
  const task = /<task-result\b[^>]*>([^]*)<\/task-result>/.exec(text)?.[1], part = (tag: string): string => task?.match(new RegExp(`<${tag}\\b[^>]*>([^]*)</${tag}>`))?.[1]!.trim() ?? "";
  // its own tags in what others wrote are escaped
  return (task === undefined ? text : [part("abort-reason").split(" — the agent is still live")[0], part("error"), part("output") || part("preview")].filter(Boolean).join("\n\n")).trim().replace(/&lt;(?=\s*\/?\s*(?:irc|system-))/gi, "<");
}

const pi = piRecords(".omp", own);
const MOST = 16 * 1024 * 1024;

/** As pi's, but it keeps a picture beside its sessions, named by what its bytes add up to. */
export const records: Records = {
  ...pi, sides,
  picture: async (record, entry, n) => {
    const kept = await pi.picture!(record, entry, n), digest = /^blob:sha256:([a-f0-9]{64})$/.exec(kept?.data ?? "")?.[1], at = record.lastIndexOf(`${sep}sessions${sep}`);
    if (!kept || !digest) return kept;
    if (at < 0) return null;
    await using file = await open(join(record.slice(0, at), "blobs", digest), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const about = await file.stat();
    if (!about.isFile() || about.size > MOST) return null;
    const bytes = await file.readFile();
    return new Bun.CryptoHasher("sha256").update(bytes).digest("hex") === digest ? { type: kept.type, data: bytes.toString("base64") } : null;
  },
};
