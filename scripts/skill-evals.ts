/**
 * Deterministic evals of a skill, with no model: skills/<name>/evals/evals.json says how each command the skill tells
 * an agent to run answers --help here, which system tools it relies on, which files it sends the agent to, and facts
 * of the code it quotes. Besides running those, this reads the skill itself: every `ovis <command>` and install.sh
 * call in its code spans and fenced blocks needs a command eval whose help names each flag the skill passes, and every
 * relative link needs a file eval, so a step added to the skill fails here until it is covered. A `runs` entry plays
 * coordinated runs by the rules its guide states (playRun): it shows what the text says to do, not that a model does it.
 *
 *   bun scripts/skill-evals.ts [skills/<name>/evals/evals.json ...]   (default: every skill's; run from the checkout)
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, normalize, relative } from "node:path";

export interface Evals {
  skill: string;
  guides?: string[];
  commands: { name: string; help: string[]; expect?: string[] }[];
  system?: string[];
  files?: string[];
  facts?: { file: string; contains: string }[];
  runs?: { guide: string; scenarios: Run[] };
}

/** One coordinated run: who said what, what each worker shows, and what must come of it. */
export interface Run {
  name: string;
  said: { by: string; text: string }[];
  shows: string[];
  /** prompts the coordinator answers, prompts left for the person, and how often the person is asked */
  expect: { answered: number; left: number; asked: number };
}

export interface Result {
  name: string;
  problem: string | null;
}

const FLAG = /(?<![\w-])--[a-z][\w-]*/g;

/**
 * A skill's fenced blocks and the prose around them. As in CommonMark, a fence closes only on a line of the same
 * character at least as long as the one that opened it, or at the end of the skill.
 */
function blocks(skill: string): { fenced: string[]; prose: string } {
  const fenced: string[] = [];
  const prose: string[] = [];
  let open: { fence: string; body: string[] } | null = null;
  for (const line of skill.split("\n")) {
    if (!open) {
      const fence = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
      if (fence) open = { fence, body: [] };
      else prose.push(line);
      continue;
    }
    const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line)?.[1];
    if (close !== undefined && close[0] === open.fence[0] && close.length >= open.fence.length) {
      fenced.push(open.body.join("\n"));
      open = null;
    } else open.body.push(line);
  }
  if (open) fenced.push(open.body.join("\n"));
  return { fenced, prose: prose.join("\n") };
}

/** The commands a skill names, by eval name, with the flags it passes them. */
export function namedCommands(skill: string): Map<string, Set<string>> {
  const { fenced, prose } = blocks(skill);
  const snippets = [
    // a line ending in a backslash goes on in the next one
    ...fenced.map((block) => block.replace(/\\\n\s*/g, " ")),
    ...[...prose.matchAll(/`([^`]+)`/g)].map((match) => match[1]!.replace(/\s+/g, " ")),
  ];
  const named = new Map<string, Set<string>>();
  const add = (name: string, args: string) => {
    const flags = named.get(name) ?? new Set<string>();
    // the JSON of --input is a tool's: a flag in it is one of the agent it starts
    for (const flag of args.replace(/(--input\s+)'[^']*'/g, "$1").matchAll(FLAG)) flags.add(flag[0]);
    named.set(name, flags);
  };
  // a flag goes with the command until the shell starts another one: each line, and each part of it after &&, ||, ; or &
  for (const pipeline of snippets.flatMap((snippet) => snippet.split(/&&|\|\||[;&\n]/))) {
    for (const command of pipeline.split("|")) {
      const match = /(?:^|[\s/\\"])ovis(?:\.cmd)?"?\s+([a-z][\w-]*)(.*)$/.exec(command);
      if (match) add(`ovis ${match[1]}`, match[2]!);
    }
    // the installer is piped into `sh -s --`, which hands it the words after `--`
    const install = /install\.sh\b(.*)$/.exec(pipeline)?.[1];
    if (install !== undefined) add("install.sh", install.includes(" -- ") ? install.slice(install.indexOf(" -- ") + 4) : install);
  }
  return named;
}

/** The targets of a skill's links, inline or through a reference definition, without their #fragment. */
function links(skill: string): Set<string> {
  const label = (text: string) => text.trim().replace(/\s+/g, " ").toLowerCase();
  const definitions = new Map<string, string>();
  for (const [, name, target] of skill.matchAll(/^ {0,3}\[([^\]]+)\]:[ \t]*<?([^\s>]+)>?/gm)) {
    if (!definitions.has(label(name!))) definitions.set(label(name!), target!);
  }
  // [text][label], [label][] and [label], but not a definition or an inline link
  const references = [...skill.matchAll(/\[([^\]]+)\](?:\[([^\]]*)\])?(?![(:])/g)].map((match) => definitions.get(label(match[2] || match[1]!)));
  const inline = [...skill.matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)].map((match) => match[1]!);
  return new Set([...inline, ...references].map((target) => target?.split("#")[0]).filter((target): target is string => !!target));
}

/** The text under a guide's `## heading`, up to the next one. */
function section(guide: string, heading: string): string {
  const [, body] = guide.split(new RegExp(`^## ${heading}$`, "m"));
  if (body === undefined) throw new Error(`the guide has no "## ${heading}"`);
  return body.split(/^## /m)[0]!.trim();
}
const unwrapped = (text: string): string => text.replace(/\s+/g, " ");

/**
 * What comes of a run when a coordinator does what the guide states and no more. The guide is read at its worst: words
 * of anyone it does not rule out start a hands-off run, and prompts are asked one by one unless it says to collect them.
 */
export function playRun(guide: string, run: Run): Run["expect"] {
  const starts = unwrapped(section(guide, "Hands-off runs").split(/\n\s*\n/)[0]!);
  const quoted = (text: string) => [...text.matchAll(/"([^"]+)"/g)].map((match) => match[1]!.toLowerCase());
  const refused = /([^.]*)never starts one\./.exec(starts)?.[1]?.toLowerCase() ?? "";
  const wasSaid = (phrases: string[]) => run.said.some(({ by, text }) => !refused.includes(by) && phrases.some((phrase) => text.toLowerCase().includes(phrase)));
  const handsOff = wasSaid(quoted(starts));
  const rows = section(guide, "Prompts a worker shows").split("\n").filter((line) => line.startsWith("|"))
    .map((line) => line.split("|").slice(1, -1).map((cell) => cell.trim().toLowerCase()));
  const decisions = run.shows.map((shown) => {
    const row = rows.find(([what]) => what?.includes(shown));
    if (!row) throw new Error(`the guide has no rule for "${shown}"`);
    // a row that quotes words is answered only once they were said too
    const words = quoted(row[0]!);
    return row[handsOff ? 1 : 2]!.startsWith("answer") && (words.length === 0 || wasSaid(words));
  });
  const left = decisions.filter((answer) => !answer).length;
  const together = unwrapped(section(guide, "One message for the person")).includes("**one** message");
  return { answered: decisions.length - left, left, asked: together ? Math.min(left, 1) : left };
}

async function help(command: string[], cwd: string): Promise<{ code: number; text: string }> {
  try {
    const child = Bun.spawn(command, { cwd, stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 60_000 });
    const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    return { code, text: out + err };
  } catch (error) {
    return { code: -1, text: String(error) };
  }
}

export async function evaluate(evalsFile: string, root: string): Promise<Result[]> {
  const evals = JSON.parse(readFileSync(join(root, evalsFile), "utf8")) as Evals;
  const documents = [evals.skill, ...(evals.guides ?? [])].map(path => ({ path, text: readFileSync(join(root, path), "utf8") }));
  const results: Result[] = [];
  const check = (name: string, problem: string | null) => results.push({ name, problem });

  const named = new Map<string, Set<string>>();
  for (const { text } of documents) for (const [name, flags] of namedCommands(text)) {
    named.set(name, new Set([...(named.get(name) ?? []), ...flags]));
  }
  if (named.size === 0) check("names commands", `${evals.skill} names no ovis or install.sh command, so nothing of it is checked`);
  if (evals.commands.length === 0) check("has command evals", `${evalsFile} lists no command eval`);
  for (const [name, flags] of named) {
    const entry = evals.commands.find((command) => command.name === name);
    if (!entry) {
      check(`covers ${name}`, `${evals.skill} names ${name}, which ${evalsFile} has no command eval for`);
      continue;
    }
    const { code, text } = await help(entry.help, root);
    if (code !== 0) {
      check(`${name} --help`, `\`${entry.help.join(" ")}\` exited ${code}: ${text.trim().split("\n").slice(-3).join(" / ")}`);
      continue;
    }
    // a flag counts only as a whole word of the help: --accounts or --account-id is not --account
    const offered = new Set([...text.matchAll(FLAG)].map((match) => match[0]));
    const missing = [...(entry.expect ?? []).filter((words) => !text.includes(words)), ...[...flags].filter((flag) => !offered.has(flag))];
    check(`${name} --help`, missing.length ? `\`${entry.help.join(" ")}\` does not say ${missing.join(", ")}` : null);
  }
  for (const entry of evals.commands.filter((command) => !named.has(command.name))) {
    check(`covers ${entry.name}`, `${evalsFile} has a command eval for ${entry.name}, which ${evals.skill} no longer names`);
  }

  for (const tool of evals.system ?? []) check(`${tool} on PATH`, Bun.which(tool) ? null : `${tool} is not on PATH`);

  const files = new Set((evals.files ?? []).map((file) => normalize(file)));
  for (const { path, text } of documents) for (const link of links(text)) {
    if (/^[a-z]+:/i.test(link)) continue;
    const file = normalize(relative(root, join(root, dirname(path), link)));
    if (!files.has(file)) check(`covers ${file}`, `${path} links ${link}, which ${evalsFile} has no file eval for`);
  }
  for (const file of files) check(`${file} exists`, existsSync(join(root, file)) ? null : `${file} does not exist`);

  for (const fact of evals.facts ?? []) {
    const path = join(root, fact.file);
    const holds = existsSync(path) && readFileSync(path, "utf8").includes(fact.contains);
    check(`${fact.file} says ${JSON.stringify(fact.contains)}`, holds ? null : `${fact.file} no longer says ${JSON.stringify(fact.contains)}`);
  }

  for (const run of evals.runs?.scenarios ?? []) {
    let problem: string | null = null;
    try {
      const came = JSON.stringify(playRun(readFileSync(join(root, evals.runs!.guide), "utf8"), run));
      const wanted = JSON.stringify({ answered: run.expect.answered, left: run.expect.left, asked: run.expect.asked });
      if (came !== wanted) problem = `${evals.runs!.guide} gives ${came}, not ${wanted}`;
    } catch (error) {
      problem = error instanceof Error ? error.message : String(error);
    }
    check(`run: ${run.name}`, problem);
  }
  return results;
}

if (import.meta.main) {
  const root = process.cwd();
  const given = process.argv.slice(2);
  const all = given.length ? given : readdirSync(join(root, "skills")).map((name) => `skills/${name}/evals/evals.json`).filter((file) => existsSync(join(root, file)));
  if (all.length === 0) throw new Error("No skills/*/evals/evals.json to run");
  let failed = 0;
  for (const file of all) {
    console.log(file);
    for (const { name, problem } of await evaluate(file, root)) {
      console.log(problem === null ? `  ok    ${name}` : `  FAIL  ${name}: ${problem}`);
      if (problem !== null) failed++;
    }
  }
  console.log(failed ? `\n${failed} skill evals failed` : "\nskill evals passed");
  process.exit(failed ? 1 : 0);
}
