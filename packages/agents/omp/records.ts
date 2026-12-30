import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { join, sep } from "node:path";
import type { Runs } from "../../wire/v1.ts";
import type { Records } from "../agent.ts";
import { endedOf, type Json, reading, type Told } from "../jsonl.ts";
import { ended, piRecords, tell, timeOf, untagged } from "../pi/records.ts";
import { sides } from "./sides.ts";
import { storeOf } from "./store.ts";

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

/** The last of these whole lines that omp wrote as this kind. */
function lastOf(kind: string, lines: Buffer): Json | null {
  const sign = `{"type":"${kind}"`;
  for (let at = lines.lastIndexOf(sign); at >= 0; at = at > 0 ? lines.lastIndexOf(sign, at - 1) : -1) {
    try { return JSON.parse(lines.toString("utf8", at, lines.indexOf(10, at))) as Json; } catch { /* it was cut by a crash, or stands in the midst of another line */ }
  }
  return null;
}
/** So much of a record is looked through at once, and so many records are kept in mind at most. */
const PIECE = 1024 * 1024, KEPT = 200;
/** What it runs by all lines of a file up to `end`, that of the last whole one. */
interface Chosen { file: string; end: number; runs: Runs }
/** The last word on the model and on the level, looked for from the end of the record back as far as that is not known. */
const chosenIn = (record: string, last: Chosen | undefined): Promise<Chosen> => reading(record, async (handle, size) => {
  const { dev, ino } = await handle.stat({ bigint: true }), file = `${dev}:${ino}`, known = last?.file === file && last.end <= size ? last : undefined, begin = known?.end ?? 0, runs: Runs = {};
  let end = begin;
  for (let to = size, piece = PIECE; to > begin && !("model" in runs && "effort" in runs);) {
    const from = Math.max(begin, to - piece), { buffer } = await handle.read(Buffer.alloc(to - from), 0, to - from, from), first = from === begin ? 0 : buffer.indexOf(10) + 1;
    // a line that is longer than this, as one with a picture
    if (from > begin && (first === 0 || from + first === to)) { piece *= 4; continue; }
    const lines = buffer.subarray(first, buffer.lastIndexOf(10) + 1), model: unknown = "model" in runs ? null : lastOf("model_change", lines)?.["model"], level = "effort" in runs ? null : lastOf("thinking_level_change", lines);
    if (typeof model === "string") runs.model = { id: model, name: model.slice(model.indexOf("/") + 1) };
    // a model may have no levels
    if (level) runs.effort = typeof level["thinkingLevel"] === "string" ? level["thinkingLevel"] : null;
    end = Math.max(end, from + first + lines.length);
    to = from + first;
  }
  return { file, end, runs: { ...known?.runs, ...runs } };
});
const chosen = new Map<string, Promise<Chosen>>();
/**
 * omp writes its model and its level down only as they change, and keeps both where somebody goes back in the talk: the last
 * word on each counts, however long ago that was. An answer names a model as well, which may have been left while it came.
 */
async function runsOf(record: string): Promise<Runs> {
  const last = chosen.get(record), now = (async () => await chosenIn(record, await last?.catch(() => undefined)))();
  // the one asked for last stands last
  chosen.delete(record);
  chosen.set(record, now);
  if (chosen.size > KEPT) chosen.delete(chosen.keys().next().value!);
  return (await now).runs;
}

const pi = piRecords(".omp", own, storeOf);
const MOST = 16 * 1024 * 1024;

/** As pi's, but for what it runs, and it keeps a picture beside its sessions, named by what its bytes add up to. */
export const records: Records = {
  ...pi, sides,
  async read(record, from) {
    const page = await pi.read(record, from), runs = page && { ...page.runs, ...await runsOf(record) };
    return runs && Object.keys(runs).length > 0 ? { ...page, runs } : page;
  },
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
