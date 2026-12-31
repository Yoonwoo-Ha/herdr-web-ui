/** The boxes in which omp 18 and 19 ask whether a tool may run, and what their agent asks itself, for properties that need hundreds of their screens: with the signs, the keys and the short forms of its public source. */
import { wrapped } from "../shown.fixture.ts";

/** The signs that somebody may have omp draw with. */
export const PRESETS = {
  unicode: { corners: "╭╮╰╯", line: "─", side: "│", tees: "├┤", pointer: "❯", radio: "○", box: "☐", keys: { up: "↑", down: "↓", enter: "⏎", escape: "⎋", tab: "⇥", space: "␣" } },
  ascii: { corners: "++++", line: "-", side: "|", tees: "++", pointer: ">", radio: "( )", box: "[ ]", keys: { up: "Up", down: "Down", enter: "Enter", escape: "Esc", tab: "Tab", space: "Space" } },
  nerd: { corners: "╭╮╰╯", line: "─", side: "│", tees: "├┤", pointer: "\uf054", radio: "\uf10c", box: "\uf096", keys: { up: "↑", down: "↓", enter: "\u{f0311}", escape: "\u{f12b7}", tab: "\u{f0312}", space: "\u{f1050}" } },
} as const;
export type Signs = keyof typeof PRESETS;

/** `text` in so many columns, with this sign where something of it has no room. */
export const within = (text: string, columns: number, sign = "…"): string => {
  if (Bun.stringWidth(text) <= columns) return text;
  let kept = "";
  for (const char of text) if (Bun.stringWidth(kept + char + sign) > columns) break; else kept += char;
  return kept + sign;
};
/** A box of omp's, over its line for messages. */
export function boxed(title: string, parts: readonly (readonly string[])[], pane: number, signs: Signs): string {
  const { corners, line, side, tees } = PRESETS[signs], [topLeft, topRight, endLeft, endRight] = corners, inner = pane - 4, head = within(` ${title} `, inner);
  const rows = parts.map((part) => part.map((row) => { const text = within(row, inner, ""); return `${side} ${text}${" ".repeat(Math.max(0, inner - Bun.stringWidth(text)))} ${side}`; }).join("\n"));
  return ["", " Run the fixture command.", "", `${topLeft}${line}${head}${line.repeat(Math.max(0, pane - 3 - Bun.stringWidth(head)))}${topRight}`, rows.join(`\n${tees[0]}${line.repeat(pane - 2)}${tees[1]}\n`),
    `${endLeft}${line.repeat(pane - 2)}${endRight}`, " ⠹ 0s > ⬢ Fixture ▶──6%──131K─", "╰─ "].join("\n");
}

/** A key as omp writes it (packages/tui/src/key-hint-format.ts). */
export const keyed = (key: string, signs: Signs): string => {
  const parts = key.split("+"), base = parts.pop()!, { keys } = PRESETS[signs], known = keys[base as keyof typeof keys];
  return parts.map((held) => `${held[0]!.toUpperCase()}${held.slice(1)}+`).join("") + (known ?? (parts.length > 0 ? base.toUpperCase() : base));
};
/** What somebody bound: of the first four omp names the first key only. */
export interface Bound { up: string; down: string; select: string; deny: string; approve: readonly string[] }
export const USUAL: Bound = { up: "up", down: "down", select: "enter", deny: "escape", approve: ["ctrl+enter", "ctrl+q"] };
const hintOf = ({ up, down, select, deny, approve }: Bound, signs: Signs, scrolls: boolean, drafts = false): string => {
  const [ups, downs, selects, denies] = [up, down, select, deny].map((key) => keyed(key, signs));
  if (drafts) return [`${keyed("enter", signs)} deny and send`, `${approve.map((key) => keyed(key, signs)).join("/")} approve`, `${denies} deny`, "Ctrl+O details"].join(" · ");
  return [`${ups}/${downs} choose`, `${selects} select`, `${approve.map((key) => keyed(key, signs)).join("/")} approve`, `${denies} deny`, "Ctrl+O details", ...scrolls ? ["PgUp/PgDn scroll"] : [], "type to deny and steer"].join(" · ");
};

/** What omp has to ask about: in `full`, as Ctrl+O shows it, and the rows of the short form, `isWhole` where these have all of it. */
export interface Call { tool: string; full: string; rows: string[]; isWhole: boolean }
export const MOST = 2_000, elided = (text: string): string => text.length <= MOST ? text : `${text.slice(0, MOST)}[…${text.length - MOST}ch elided…]`;
export type Version = "18.10" | "18" | "19";
/** What 18.10 has of a detail of several lines (`compactApprovalDetail`): how many there are, behind the first one or in its place. */
const counted = (detail: string): string => {
  const [head = "", ...more] = detail.split("\n"), count = `${more.length} line${more.length === 1 ? "" : "s"} in the tool call`;
  return more.length === 0 ? detail : head.trimEnd().endsWith(":") ? `${head.trimEnd()} ${count}` : `${head.trimEnd()} … +${count}`;
};
/** `approvalSummary` in packages/coding-agent/src/tools/approval.ts of 18.13 and 19.9: the first line of each detail, on one row, and since 19 a small object with all of it. 18.10 has a row for each. */
function short(details: readonly string[], version: Version): string {
  if (version === "18.10") return details.map(counted).join("\n");
  let omits = false;
  const row = details.map((detail) => {
    const [head = "", next, more] = detail.split("\n", 3), isLabel = head.trimEnd().endsWith(":") && next !== undefined;
    if (version === "19" && isLabel && /^[{[]$/.test(next.trim())) {
      const all = detail.slice(head.length + 1).split("\n").map((line) => line.trim()).join(" ");
      omits ||= all.length > 160;
      return `${head.trimEnd()} ${all.slice(0, 160).trimEnd()}`;
    }
    omits ||= isLabel ? more !== undefined : next !== undefined;
    return isLabel ? `${head.trimEnd()} ${next.trim()}` : head.trimEnd();
  }).join(" · ");
  return omits ? `${row} …` : row;
}
/** What it leaves out of that without a sign: 18.13 all of a line before its last carriage return and each key to a terminal (`sanitizeDisplayLines`), 19.9 such keys that are whole (`stripEscapes`). What is left of others no terminal draws. */
const ESC = "\x1b", BELL = "\x07", KEY = new RegExp(String.raw`${ESC}(?:\[[0-?]*[ -/]*[@-~]|[\]_X^][^${BELL}${ESC}]*(?:${BELL}|${ESC}\\)|P[^${ESC}]*${ESC}\\|[ -/]*[0-~])`, "g"), UNDRAWN = /(?![\t\n])\p{Cc}/gu;
const cleaned = (text: string, version: Version): string => text.split(/\r?\n/).map((line) => (version !== "19" ? Bun.stripANSI(line.slice(line.lastIndexOf("\r") + 1)) : line.replace(KEY, "")).replace(UNDRAWN, "").replaceAll("\t", "   ")).join("\n");
/** What omp says of a call whose tool has no words for that (`formatApprovalArguments`): JSON, but each line of a longer text on a row of its own. */
export function argumentsOf(value: unknown): string {
  const laid = (value: unknown, before: string): string => {
    if (typeof value === "string") { const text = value.replace(/\r\n?/g, "\n").replaceAll("\t", "   "); return text.includes("\n") ? `"\n${text.split("\n").map((line) => `${before}  ${JSON.stringify(line).slice(1, -1)}`).join("\n")}\n${before}"` : JSON.stringify(text); }
    if (value === null || typeof value !== "object") return String(value);
    const isList = Array.isArray(value), all = Object.entries(value).map(([key, one]) => `${before}  ${isList ? "" : `${JSON.stringify(key)}: `}${laid(one, `${before}  `)}`);
    return `${isList ? "[" : "{"}\n${all.join(",\n")}\n${before}${isList ? "]" : "}"}`;
  };
  return `Arguments:\n${elided(laid(value, ""))}`;
}
/** `details`: as a tool gives them, each with a name before it. */
export function called(tool: string, details: readonly string[], version: Version = "18"): Call {
  const row = short(details, version);
  return { tool, rows: cleaned(row, version).split("\n"), full: cleaned(details.join("\n"), version), isWhole: !(version === "18.10" ? / in the tool call$/m : / …$/m).test(row) && !details.join("").includes("ch elided…]") };
}

export type Choice = "once" | "session" | "deny" | "directory" | "file" | "remember";
/** Its approval as it stands (packages/tui/src/overlays/approval-dialog.ts of 18.13, and approval-dialog.tsx of 19). `drafts`: there are words in the line under it, and Enter denies and sends these. */
export interface Stands { call: Call; expanded: boolean; grants: boolean; session: boolean; bound: Bound; signs: Signs; pane: number; at: number; left?: number | undefined; drafts?: boolean }
export const choicesOf = ({ grants, session }: Stands): Choice[] => [...grants ? ["remember", "directory", "file"] as const : [], "once", ...session ? ["session" as const] : [], "deny"];
export function drawn(now: Stands): { screen: string; /** Those of them that are of the call. */ rows: string[]; isWhole: boolean } {
  const { call, expanded, grants, bound, signs, pane, left, drafts } = now, at = drafts ? choicesOf(now).length - 1 : now.at, inner = pane - 4, { box, pointer } = PRESETS[signs];
  const names: Record<Choice, string> = {
    remember: `${box} Remember across sessions`, directory: "Approve Directory: /srv/shop/notes", file: "Approve File", once: grants ? "Approve Once" : "Approve", session: `Approve ${call.tool} for this session`, deny: drafts ? "Deny and send message" : "Deny",
  };
  const lay = (columns: number): string[] => expanded ? call.full.split("\n").flatMap((row) => wrapped(row, columns)) : call.rows.map((row) => within(row, columns));
  const all = lay(inner), scrolls = all.length > 8, details = scrolls ? lay(inner - 1).slice(0, 8).map((row, i) => `${row.padEnd(row.length + Math.max(0, inner - 1 - Bun.stringWidth(row)))}${i === 0 ? "█" : "│"}`) : all;
  const rows = choicesOf(now).map((choice, i) => `${i === at ? pointer : " "} ${names[choice]}`);
  return {
    rows: details,
    screen: boxed(`Allow tool: ${call.tool}${left === undefined ? "" : ` (${left}s)`}`, [[...grants ? ["Reason: target not yet approved"] : [], ...details, ...rows], [within(hintOf(bound, signs, scrolls, drafts), inner)]], pane, signs),
    isWhole: !scrolls && (expanded ? !call.full.includes("ch elided…]") && !/^\+\d+ more (?:op|task)s?$/m.test(call.full) : call.isWhole && call.rows.every((row) => Bun.stringWidth(row) <= inner)),
  };
}

/** The rows with the names of its questions (packages/tui/src/components/tab-bar.ts): a row begins with a name, or with what stands before one. */
export function tabsOf(labels: readonly string[], columns: number): string[] {
  const rows = [""], room = (chunk: string): boolean => !rows.at(-1) || Bun.stringWidth(rows.at(-1)! + chunk) <= columns;
  for (const chunk of [...labels, "Submit"].flatMap((one, at) => [...at > 0 ? ["  "] : [], ` ${one} `])) if (room(chunk)) rows[rows.length - 1] += chunk; else rows.push(chunk);
  return rows;
}

/** A question as omp's tool is given it (`raw`, in Markdown), and the lines that omp draws of it: each with its sign, before it is wrapped. Under an answer may stand what it is, and what comes of it. */
export interface Ask { header: string; raw: string; lines: { sign: string; text: string }[]; many: boolean; options: { label: string; raw: string; description?: { raw: string; text: string } | undefined; preview?: string | undefined }[] }
/** So many rows it has for a question, and so many for what stands under an answer. */
const HEADING = 4, UNDER = 2;
/**
 * Its dialog (packages/tui/src/overlays/ask-dialog.ts of 18.13) at the question `at`, and what that shows of its words. Dots tell that it
 * leaves some of these out, and of what stands under an answer only a key, where the row of the keys has room for that.
 */
export function askDrawn(asks: readonly Ask[], at: number, pane: number, signs: Signs, pointer = 0): { screen: string; shown: string } {
  const { lines, options, many } = asks[at]!, inner = pane - 4, { pointer: points, radio, box, keys: { enter, space, up, down, tab, escape } } = PRESETS[signs];
  const under = (first: string, text: string): string[] => wrapped(text, inner - Bun.stringWidth(first)).map((row, i) => (i === 0 ? first : " ".repeat(Bun.stringWidth(first))) + row);
  const heading = lines.flatMap(({ sign, text }) => under(sign, text)), rest = heading.slice(HEADING - 1).map((row) => row + " ".repeat(Math.max(0, inner - Bun.stringWidth(row)))).join(" ");
  const words = heading.length > HEADING ? [...heading.slice(0, HEADING - 1), within(rest, inner)] : heading, told = options.map(({ description }) => description ? wrapped(description.text, inner - 6) : []), cut = heading.length > HEADING || told.some((rows) => rows.length > UNDER), several = asks.length > 1 || many;
  const body = [...options, { label: "Other (type your own)" }].flatMap(({ label, preview = "" }: Partial<Ask["options"][number]>, i) => [
    ...under(`${i === pointer ? points : " "} ${many ? box : radio} `, label!), ...(told[i] ?? []).slice(0, UNDER).map((row) => `      ${row}`), ...preview.split("\n").filter(Boolean).map((row) => `      │ ${row}`),
  ]);
  const hint = [many ? `${space} toggle · ${enter} next` : `${enter} select · n note`, `${up}/${down} move`, ...several ? [`${tab}/←/→ question`] : [], `${escape} cancel`, "Alt+H hide", ...cut ? ["Ctrl+O expand"] : []].join(" · ");
  return { shown: words.join("\n"), screen: boxed("Ask", [[...several ? tabsOf(asks.map(({ header }) => header), inner) : [], ...words], [...body, "", ""].slice(0, Math.max(5, body.length)), [within(hint, inner)]], pane, signs) };
}
