import { readdir, readFile, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { Records, Stretch } from "../agent.ts";
import { beside, type Line, PAGE, rowsBefore, stretch, titled } from "../jsonl.ts";
import { filesIn, geminiHomes, NAME, placesOf } from "./files.ts";
import { namedIn, own, SLACK_MS } from "./own.ts";
import { programOf } from "./program.ts";
import { follow, goesOn, type Session, tell } from "./session.ts";

/** The one its command names, then those of its folder, the newest first: none that was written to last before the program began, as that writes there when it begins one or goes back to it. */
const of: Records["of"] = async ({ folder, processes, past }) => {
  const homes = await geminiHomes({ processes, ...past && { past } }), program = past ? null : await programOf({ processes });
  const files = (await Promise.all(homes.map(async (home) => (await Promise.all((await placesOf(home, folder)).map(filesIn))).flat()))).flat();
  const id = program ? namedIn(program.argv) : undefined, since = program ? program.began - SLACK_MS : 0;
  return files.filter(({ changed }) => changed >= since).sort((a, b) => Number(b.id === id) - Number(a.id === id) || b.changed - a.changed).slice(0, past ? 100 : 20).map(({ path }) => path);
};

/** The folder that this conversation has of its own in another one. A file whose first line is gone has only the beginning of its name. */
async function folderIn(at: string, record: string, { head }: Session): Promise<string | null> {
  const [, , , id] = NAME.exec(basename(record)) ?? [], whole: unknown = head["sessionId"] ?? (await readdir(at).catch(() => [])).find((name) => id && name.startsWith(`${id}-`));
  return typeof whole === "string" ? join(at, whole) : null;
}

const rowsOf = ({ lines }: Session) => (from: number, to: number, most: number): Line[] => { const all = lines.filter(({ at }) => at >= from && at < to); return most < 0 ? all : all.slice(-most); };

export const records: Records = {
  of, own,
  async read(record, from = {}): Promise<Stretch | null> {
    const session = await follow(record), rows = rowsOf(session), after = (told: Stretch): Stretch => ({ ...told, after: [told.after, session.end, session.epoch].join() });
    if ("after" in from) {
      // where to go on, how far it was read, and what stood before
      const [next, seen, epoch] = from.after.split(",") as [string, string, string];
      if (epoch !== session.epoch || Number(seen) > session.end) return null;
      const lines = session.lines.filter(({ at, end }) => at >= Number(next) || end > Number(seen));
      return after(stretch(lines, tell, null, session.end, rowsBefore(lines, tell, rows, from)));
    }
    for (let most = PAGE; ; most *= 2) {
      const lines = rows(0, from.before === undefined ? Infinity : Number(from.before), most), whole = lines.length < most;
      const told = stretch(lines, tell, whole ? null : String(lines[0]!.at), session.end, rowsBefore(lines, tell, rows, from));
      if (whole || told.entries.length >= PAGE) return after(told);
    }
  },
  work: async (record) => (await follow(record)).work,
  leaves: async (record, since) => (await follow(record)).lines.some((line) => goesOn(line, since)),
  async helper(record, task) {
    const session = await follow(record), folder = session.work.tasks().some(({ id }) => id === task) ? await folderIn(dirname(record), record, session) : null, path = folder && join(folder, `${task}.jsonl`);
    return path && await stat(path).then(() => true, () => false) ? path : null;
  },
  async detail(record, entry) {
    const [at, index] = entry.split(".").map(Number) as [number, number], session = await follow(record), told = session.lines.filter((line) => line.at === at).flatMap(({ value }) => tell(value)), call = told[index];
    if (call?.type !== "call") return null;
    const answer = told.find((item) => item.type === "answer" && item.call === call.call), { plan_filename: file } = call.input;
    // what somebody is asked about stands in a file alone
    const folder = call.name === "exit_plan_mode" && typeof file === "string" ? await folderIn(dirname(dirname(record)), record, session) : null, planFilePath = folder && join(folder, "plans", basename(file)), plan = planFilePath && await beside(planFilePath).catch(() => null);
    return { given: { ...call.input, ...plan && { plan, planFilePath } }, answer: answer?.type === "answer" ? answer.text : null, call: call.call };
  },
  async picture(record, entry, n) {
    const [at, index] = entry.split(".").map(Number) as [number, number], told = (await follow(record)).lines.filter((line) => line.at === at).flatMap(({ value }) => tell(value)), item = told[index];
    const from = item?.type === "call" ? told.find((one) => one.type === "answer" && one.call === item.call) : item;
    return (from && "pictures" in from ? from.pictures?.[n] : undefined) ?? null;
  },
  // it only grows, or is another file
  mark: async (record) => { const { ino, size } = await stat(record); return `${ino}.${size}`; },
  size: async (record) => (await stat(record)).size,
  first: async (record) => firstSaid(await follow(record)),
  async about(record) {
    const [session, { mtimeMs: at }, folder] = await Promise.all([follow(record), stat(record), readFile(join(dirname(dirname(record)), ".project_root"), "utf8").catch(() => "")]), { sessionId: resume, summary, kind } = session.head;
    const said = firstSaid(session) ?? session.lines.flatMap(({ value }) => tell(value)).find((item) => item.type === "user");
    // Gemini goes on with none in which nobody said anything
    if (!said || typeof resume !== "string" || kind === "subagent" || !folder.trim()) return null;
    return { resume, folder: folder.trim(), title: titled(typeof summary === "string" && summary.trim() ? summary : typeof said === "string" ? said : said.text), at };
  },
};

/** What a person said first, but for a command: that says nothing of what it is about. */
function firstSaid({ lines }: Session): string | null {
  for (const { value } of lines) for (const item of tell(value)) if (item.type === "user" && /^\s*[^\s/!]/.test(item.text)) return titled(item.text);
  return null;
}
