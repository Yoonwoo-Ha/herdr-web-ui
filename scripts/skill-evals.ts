/**
 * Deterministic evals of a skill, with no model: skills/<name>/evals/evals.json says how each command the skill tells
 * an agent to run answers --help here, which system tools it relies on, which files it sends the agent to, and facts
 * of the code it quotes. Besides running those, this reads the skill itself: every `ovis <command>` and install.sh
 * call in its code spans and fenced blocks needs a command eval whose help names each flag the skill passes, and every
 * relative link needs a file eval, so a step added to the skill fails here until it is covered. A `runs` entry plays
 * coordinated runs from typed grants and cards (playRun), independent of guide wording.
 *
 *   bun scripts/skill-evals.ts [skills/<name>/evals/evals.json ...]   (default: every skill's; run from the checkout)
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, normalize, relative } from "node:path";
import { parseCallArgs, resolvePropertyKey } from "../apps/cli/sdk-cmd.ts";
import { guides } from "../apps/cli/sdk-guides.ts";
import { plan, type Card, type Grant } from "../apps/cli/worker-prompts.ts";
import { getSurfaceSchema, OVIS_SDK_SURFACE } from "../packages/sdk/surface-registry.ts";

export interface Evals {
  skill: string;
  guides?: string[];
  commands: { name: string; help: string[]; expect?: string[] }[];
  system?: string[];
  files?: string[];
  facts?: { file: string; contains: string }[];
  runs?: { scenarios: Run[] };
}

/** One coordinated run expressed as typed grants and prompt cards. */
export interface Run {
  name: string;
  /** Structured facts used by the offline policy. No authorization is inferred from prose. */
  grants: Grant[];
  cards: (Pick<Card, "kind"> & Partial<Omit<Card, "id" | "kind">>)[];
  /** prompts the coordinator answers, prompts left for the person, and how often the person is asked */
  expect: { answered: number; left: number; asked: number };
}

export interface Result {
  name: string;
  problem: string | null;
}

const FLAG = /(?<![\w-])--[a-z][\w-]*/g;
const categories = new Set(OVIS_SDK_SURFACE.map(({ category }) => String(category)));

// Read literal example arguments without starting a shell or expanding variables.
function exampleArgs(line: string): string[] {
  const args: string[] = [];
  let word = "", quote = "", started = false;
  for (let at = 0; at < line.length; at++) {
    const ch = line[at]!;
    if (!quote && /\s/.test(ch)) {
      if (started) args.push(word);
      word = "";
      started = false;
      continue;
    }
    if (!quote && (!started && ch === "#" || /[;&|]/.test(ch))) break;
    started = true;
    if (ch === quote) quote = "";
    else if (!quote && (ch === "'" || ch === '"')) quote = ch;
    else if (quote !== "'" && ch === "\\") {
      if (++at >= line.length) throw new Error("incomplete escape");
      word += line[at];
    } else word += ch;
  }
  if (quote) throw new Error("unclosed quote");
  if (started) args.push(word);
  return args;
}

const unwrapped = (text: string) => text.replace(/\\\r?\n[ \t]*/g, " ");

/** Validate the CLI examples offline, including their argument objects. Never run a sample write. */
export function sdkSurfaceProblems(source: string): string[] {
  const text = unwrapped(source);
  const problems = new Set<string>();
  for (const [, topic] of text.matchAll(/\bovis sdk guide ([a-z][\w-]*)/g)) {
    if (!guides.has(topic!)) problems.add(`unknown guide ${topic}`);
  }
  for (const [, name] of text.matchAll(/\bovis\s+sdk\s+(?:call|describe)\s+([\w-]+\.[\w-]+)/g)) {
    if (!getSurfaceSchema(name!)) problems.add(`unknown SDK tool ${name}`);
  }
  for (const [, category, method] of text.matchAll(/`([\w-]+)\.([\w-]+)`/g)) {
    const name = `${category}.${method}`;
    if (categories.has(category!) && !getSurfaceSchema(name)) problems.add(`unknown SDK tool ${name}`);
  }
  const { fenced, prose } = blocks(text);
  const check = (name: string, rest: string) => {
    const schema = getSurfaceSchema(name);
    if (!schema) return;
    try {
      const { input } = parseCallArgs([name, ...exampleArgs(rest)]);
      const parsed = schema.safeParse(input);
      if (!parsed.success) problems.add(`${name} --input: ${parsed.error.message}`);
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      problems.add(`${name} --input: ${why}`);
    }
  };
  for (const block of fenced) {
    for (const [, name, rest] of block.matchAll(/^[ \t]*ovis[ \t]+sdk[ \t]+call[ \t]+([\w-]+\.[\w-]+)(.*)$/gm)) check(name!, rest!);
  }
  // Inline tool names alone describe the API. Validate explicit input examples too.
  for (const [, name, input] of prose.matchAll(/\bovis[ \t]+sdk[ \t]+call[ \t]+([\w.-]+)[ \t]+(--input[ \t]+'[^']*')/g)) {
    check(name!, input!);
  }
  return [...problems];
}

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
    ...fenced.map(unwrapped),
    ...[...prose.matchAll(/`([^`]+)`/g)].map((match) => match[1]!.replace(/\s+/g, " ")),
  ];
  const named = new Map<string, Set<string>>();
  const add = (name: string, args: string) => {
    const flags = named.get(name) ?? new Set<string>();
    const tool = name === "ovis sdk" ? /^\s*call\s+([\w.-]+)/.exec(args)?.[1] : undefined;
    const entry = tool && OVIS_SDK_SURFACE.find(item => item.name === tool);
    // the JSON of --input is a tool's: a flag in it is one of the agent it starts
    for (const flag of args.replace(/(--input\s+)'[^']*'/g, "$1").matchAll(FLAG)) {
      const key = flag[0].slice(2).replace(/^no-/, "");
      if (entry && Object.hasOwn(entry.inputSchema.properties, resolvePropertyKey(key, entry))) continue;
      flags.add(flag[0]);
    }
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

/** Applies the typed offline coordinator policy, independent of guide formatting. */
export function playRun(run: Run): Run["expect"] {
  const defaults: Omit<Card, "id" | "kind"> = {
    ownedWorker: true, inScope: true, fallback: false, truncated: false, oneTimeOption: true,
    ownNewWorktree: true, trustedBase: true, ownBranch: true, sameRepo: true, briefRequestsPublish: true,
  };
  const cards = run.cards.map((card, index) => ({ ...defaults, ...card, id: `prompt-${index}` }));
  const result = plan(run.grants, cards);
  return { answered: result.answer.length, left: result.leave.length, asked: result.messages };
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
  for (const { path, text } of documents) {
    for (const problem of sdkSurfaceProblems(text)) check(path, problem);
  }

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
      const came = JSON.stringify(playRun(run));
      const wanted = JSON.stringify({ answered: run.expect.answered, left: run.expect.left, asked: run.expect.asked });
      if (came !== wanted) problem = `${evalsFile} gives ${came}, not ${wanted}`;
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
