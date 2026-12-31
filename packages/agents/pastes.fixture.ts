/**
 * How each agent draws what is pasted into its empty line, as its recordings show it: ../api/talk.property.test.ts holds
 * this against them. Where a row wraps is each program's own, and nothing here says it.
 */

/** What a line holds: one paste, with what somebody typed before and behind it. */
export interface Held { paste: string; before?: string; behind?: string }
/**
 * The size of the terminal, and what stands in it over the line. `proposes`: how the last word goes on for a program that says so.
 * `offers`: the commands that a program lists while one is written, by name and by what they do. A drawing says so where no list was recorded.
 */
export interface View { columns: number; rows: number; over: readonly string[]; proposes?: string; offers?: readonly (readonly [name: string, what: string])[] }
/** The rows of the line that are in sight. `cut`: more stand over them. `all`: those too, of a program that draws every row: they leave the terminal at its top, and it has them stored. */
interface Line { rows: string[]; cut: boolean; all?: string[] }
export interface Drawing {
  agent: string;
  /** The version it was seen in, and its display where it has several. */
  of: string;
  line(held: Held, view: View): Line;
  /** No recording tells how it draws a text that is higher than the terminal. */
  isLow?: true;
  /** All rows of the terminal, the last ones in sight. Without a line that is empty. */
  screen(view: View, held?: Held, line?: Line): string[];
}
/** A list stands there only as long as nothing but the name of a command is written. */
const isCommand = (held?: Held): boolean => held !== undefined && /^\/\S*$/.test(held.paste) && !held.before && !held.behind;
/** Whether a recording tells how this looks: of a list, and of a line where that `isLow`, only as long as the terminal has room for all of it. */
export const isKnown = (drawing: Drawing, view: View, held: Held): boolean =>
  !(drawing.isLow || (isCommand(held) && view.offers?.length)) || drawing.screen({ ...view, over: [] }, held, drawing.line(held, view)).length <= view.rows;
export const drawn = (drawing: Drawing, view: View, held?: Held): string => drawing.screen(isCommand(held) ? view : { ...view, offers: [] }, held, held && drawing.line(held, view)).slice(-view.rows).join("\n");
/** What the terminal has stored by then, without colours. */
export function stored(drawing: Drawing, view: View, held?: Held): string {
  const all = held && drawing.line(held, view).all;
  return Bun.stripANSI(all ? drawing.screen({ ...view, offers: [] }, held, { rows: all, cut: false }).join("\n") : drawn(drawing, view, held));
}

const sgr = (look: string, text: string): string => `\x1b[0;${look}m${text}\x1b[0m`;
const CURSOR = sgr("7", " ");
const signs = new Intl.Segmenter();

/** `text` in rows of so many columns: broken at blanks, and a word that is longer than a row where that ends; or `anywhere`. */
function wrapped(text: string, columns: number, anywhere = false): string[] {
  return text.split("\n").flatMap((line) => {
    const rows = [""];
    for (const part of anywhere ? [line] : line.match(/\s+|\S+/g) ?? []) {
      if (!anywhere && rows.at(-1) && /\S/.test(part) && Bun.stringWidth(part) <= columns && Bun.stringWidth(rows.at(-1)! + part) > columns) rows.push("");
      for (const { segment } of signs.segment(part)) {
        if (Bun.stringWidth(rows.at(-1)! + segment) > columns) rows.push("");
        rows.push(rows.pop()! + segment);
      }
    }
    return rows;
  });
}
const last = (rows: string[], room = Infinity): Line => ({ rows: rows.slice(-room), cut: rows.length > room }), leaving = (rows: string[], room: number): Line => ({ ...last(rows, room), all: rows });
const rowsIn = (text: string): number => text.split("\n").length;
/** What a program has of a paste, with so much for a tab. */
const kept = (text: string, tab: string): string => text.replace(/\r\n?/g, "\n").replace(/[^\P{Cc}\t\n]/gu, "").replaceAll("\t", tab);
/** All that stands there, with the sign that `folds` gives a long paste. The terminal has no room for a family of four. */
const text = ({ paste, before = "", behind = "" }: Held, tab: string, folds: (paste: string) => string | null): string => `${before}${folds(paste) ?? kept(paste, tab).replaceAll("👨‍👩‍👧‍👦", "👨‍👩‍")}${behind}`;
/** A lone sign as wide as two letters leaves the second one of the program's own words there, in their look. */
const leftOf = (row: string, look: string): string => /^\p{Extended_Pictographic}$/u.test(row) ? sgr(look, "s") : "";
const behind = (rows: readonly string[], sign: string, indent: string): string[] => rows.map((row, at) => (at === 0 ? sign : indent) + row);
/** A row of words in this look, "" for the terminal's own. `sign`: that of the sign of a long paste, by which nobody may take what stands behind it for something else; nothing where the program has folded none, as words may read like one. */
const tinted = (row: string, look: string, sign: string | null | undefined): string => !sign ? look ? sgr(look, row) : row : row.split(/(\[Pasted[^\]]*\]?|(?:📄|\[F\]) #1)/).map((part, at) => part && (at % 2 === 1 ? sgr(sign, part) : look ? sgr(look, part) : part)).join("");
const padded = (row: string, columns: number): string => row + " ".repeat(Math.max(1, columns - Bun.stringWidth(row)));
type Part = readonly [look: string, words: string];
/** A row of parts, each in its look, that ends where it has no more room; `fill`: with blanks to there. */
function rowOf(room: number, parts: readonly Part[], fill = false): string {
  let left = room;
  const drawn = parts.map(([look, words]) => { const part = wrapped(words, left, true)[0]!; left -= Bun.stringWidth(part); return look ? sgr(look, part) : part; });
  return drawn.join("") + (fill ? " ".repeat(Math.max(0, left)) : "");
}
/** The rows of a list of commands, so many at once, the first with the pointer. `more`: what stands under them where there are others. */
const offered = ({ offers = [] }: View, most: number, row: (name: string, what: string, isAt: boolean) => string, more: (left: number, all: number) => string[] = () => []): string[] =>
  offers.length === 0 ? [] : [...offers.slice(0, most).map(([name, what], at) => row(name.padEnd(12), what, at === 0)), ...offers.length > most ? more(offers.length - most, offers.length) : []];

/** Pi's own way, which others have from it. */
function asPi(paste: string, tab = "    "): string | null {
  const all = kept(paste, tab), rows = rowsIn(all);
  return rows > 10 ? `[paste #1 +${rows} lines]` : all.length > 1000 ? `[paste #1 ${all.length} chars]` : null;
}
function asCodex(paste: string): string | null {
  const all = Array.from(kept(paste, "\t")).length;
  return all > 1000 ? `[Pasted Content ${all} chars]` : null;
}
const asClaude = (paste: string): string | null => { const breaks = rowsIn(kept(paste, "")) - 1; return breaks > 2 || paste.length > 800 ? `[Pasted text #1${breaks ? ` +${breaks} lines` : ""}]` : null; };
const asOpencode = (paste: string): string | null => { const all = kept(paste, "\t").trim(), rows = rowsIn(all); return rows > 2 || all.length > 150 ? `[Pasted ~${rows} lines]` : null; };
const asGemini = (paste: string): string | null => { const all = kept(paste, "\t"), rows = rowsIn(all); return rows > 5 ? `[Pasted Text: ${rows} lines]` : all.length > 500 ? `[Pasted Text: ${all.length} chars]` : null; };
const asGrok = (paste: string): string | null => { const rows = rowsIn(kept(paste, "")); return rows > 3 ? `[Pasted: ${rows} lines]` : null; };

/** Its classic display draws every row, and those that have no room leave the terminal at its top; the other one `scrolls` a box higher than half the terminal. */
const claude = (of: string, scrolls: boolean): Drawing => ({
  agent: "claude", of,
  line: (held, { columns, rows }) => { const all = wrapped(text(held, "    ", asClaude), columns - 4); return scrolls ? last(all, Math.floor(rows / 2)) : leaving(all, rows - 2); },
  screen(view, _, { rows, cut } = { rows: [""], cut: false }) {
    const { columns, over } = view, rule = sgr("38;2;136;136;136", "─".repeat(columns)), list = offered(view, 5, (name, what, isAt) => rowOf(columns, [["", "  "], [isAt ? "38;2;177;185;249" : "38;2;168;168;168", `${isAt ? "❯" : " "} /${name} ${what}`]]));
    return [...over, ...list, rule, ...behind([...rows.slice(0, -1), rows.at(-1)! + CURSOR], cut ? "  " : "❯ ", "  "), rule, `  ${sgr("38;2;255;193;7", "⏵⏵ auto mode on")}${sgr("38;2;168;168;168", " (shift+tab to cycle)")}`];
  },
});

/** `ruled`: between two rules, as where nobody told it the colours of its terminal. A line without room for all its rows says so at the end of the first, and leaves nothing under it. */
const codex = (of: string, ruled: boolean): Drawing => ({
  agent: "codex", of,
  line: (held, { columns, rows }) => last(wrapped(text(held, " ", asCodex), columns - 4), Math.max(8, rows - 10)),
  screen(view, held, line) {
    const { columns, over } = view, list = offered(view, 8, (name, what, isAt) => rowOf(columns, [[isAt ? "1;7" : "2", `${isAt ? "›" : " "} /${name} ${what}`]]));
    const edge = ruled ? sgr("38;2;128;128;128", "─".repeat(columns)) : "", sign = `${sgr("1", "›")} `, rows = line ? behind(line.rows.map((row) => tinted(row, "", held && asCodex(held.paste) && "38;5;6")), sign, "  ") : [sign + sgr("2", "Ask Codex to do anything")];
    if (line?.rows.length === 1) rows[0] += leftOf(line.rows[0]!, "2");
    if (line?.cut) rows[0] = `${padded(rows[0]!, columns - 1)}↑`;
    return [...over, "", ...list, edge, ...rows, edge, ...line?.cut ? [] : [`  ${sgr("38;2;246;226;183", "stub default")} · ${sgr("38;2;171;223;167", "~/proj")}`, ""]];
  },
});

const listAsPi = (view: View, room: number): string[] => offered(view, 5, (name, what, isAt) => rowOf(room, isAt ? [["38;2;167;152;215", `→ ${name} ${what}`]] : [["", `  ${name}`], ["38;2;157;165;169", ` ${what}`]]), (_, all) => [sgr("38;2;157;165;169", `  (1/${all})`)]);
const piRoom = ({ rows }: View): number => Math.max(5, Math.floor(rows * 0.3));
const pi: Drawing = {
  agent: "pi", of: "1.4.0",
  line: (held, view) => last(wrapped(text(held, "    ", asPi), view.columns), piRoom(view)),
  screen(view, _, { rows, cut } = { rows: [""], cut: false }) {
    const { columns, over } = view, rule = "─".repeat(columns), foot = (words: string): string => sgr("2", words);
    return [...over, "", foot(cut ? `─── ↑ 11 more ${rule}`.slice(0, columns) : rule), ...rows.slice(0, -1), rows.at(-1)! + CURSOR, foot(rule), ...listAsPi(view, columns), foot("~/proj"), foot("0.0%/100k (auto)        stub")];
  },
};
const omo: Drawing = {
  agent: "omo", of: "5.1.203",
  line: (held, view) => last(wrapped(text(held, "    ", asPi), view.columns - 3), piRoom(view)),
  screen(view, _, { rows, cut } = { rows: [""], cut: false }) {
    const { columns, over } = view, rule = "─".repeat(columns), sign = `${sgr("2", "❯")} `;
    return [...over, "", sgr("2", cut ? `─── ↑ 11 more ${rule}`.slice(0, columns) : rule), ...behind([...rows.slice(0, -1), rows.at(-1)! + CURSOR], cut ? "  " : sign, "  "), sgr("2", rule), ...listAsPi(view, columns - 2).map((row) => `  ${row}`), `${sgr("38;5;5", "~/proj")}${sgr("2", " • 0/100K (0.0%) (auto)")}`, "(😺 OmO Native by Q Kim) done"];
  },
};

/** What an omp draws in place of its usual signs, by its setting `symbolPreset`. */
const SIGNS = {
  "the signs of a Nerd Font": { "❯": "\uf054", "π": "\u{f0d57}", "◒": "\uec19", "⬢": "\uec19", "▶": "\ue0b0", "┃": "\u{f0068}", "◫": "\ue70f", "⟲": "\u{f0068}" },
  "plain signs": { "─": "-", "│": "|", "╭": "+", "╮": "+", "╰": "+", "╯": "+", "❯": ">", "π": "pi", "◒": "[M]", "⬢": "[M]", "▶": ">", "┃": "|", "◫": "ctx:", "⟲": "[A]", "📄": "[F]", "█": "|" },
};
/** The sign for a long paste says nothing of it: a card over the line tells how it begins, and its size. `goesOn`: of a word that somebody has begun it proposes the rest. `cursor`: one that it draws itself, where the terminal's is turned off. `works`: its status begins with a turning sign then, and has no `π`, by whose colour its reader knows what it proposes. `signs`: those that it draws all with but the ones before its line. */
const omp = (of: string, faint: string, goesOn: boolean, cursor = "", shape: "band" | "box" | "claude" | "pi" | "borderless" | "rule" | "field" | "rail" = "band", works = false, signs: Readonly<Record<string, string>> = {}): Drawing => {
  const own = (words: string): string => words.replace(/./gu, (one) => signs[one] ?? one), sign = own("📄 #1"), sizeOf = ({ paste }: Held): string | undefined => /(?:\+\d+ lines|\d+ chars)/.exec(asPi(paste.normalize("NFC"), "   ") ?? "")?.[0];
  return {
    agent: "omp", of,
    line: (held, { columns, rows }) => last(wrapped(text(held, "   ", () => sizeOf(held) ? `${sign} ` : null), columns - 4), Math.max(6, rows - 12)),
    screen(view, held, line) {
      const { columns, over, proposes = "ing" } = view;
      const size = held && sizeOf(held), first = size ? kept(held.paste, "   ").split("\n") : [], look = (colour: string, words: string): string => sgr(`38;2;${colour}`, words);
      const card = size ? [own(`╭── ${sign} ───╮`), ...[0, 1, 2, 3].map((at) => `${own("│")}${(first[at] ?? "").replace(/[^ -~]/g, "").slice(0, 12).padEnd(12)}${own("│")}`), own(`╰ ${`${size} `.padEnd(11, "─")}╯`)] : [];
      const rows = line?.rows.map((row, at, all) => tinted(row, "38;2;229;229;231", size && "1;38;2;105;220;158") + (at === all.length - 1 ? cursor : "") + (goesOn && !size && at === all.length - 1 && /\p{L}$/u.test(row) ? look(faint, proposes) : "")) ?? [`${cursor}${look("229;229;231", " ".repeat(40))}${look("0;180;255", "⇧⇥")} ${sgr(`3;38;2;${faint}`, "to change thinking effort")}`];
      const what = `${look("0;180;255;48;2;15;18;22", own("◒ stub"))} ${look("15;18;22", own("▶"))}${look("0;180;255", own("───10%────┃──100K─"))}`, foot = ` ${look(faint, own("π"))} · ${look("0;180;255", own("⬢ stub"))} · ~/proj · ${own("◫")} 5.8%/131K ${own("⟲")}`;
      // only the names have the terminal's own colour, and what somebody typed never has that
      const [accent, grey] = ["38;2;0;180;255", "38;2;156;163;176"], list = offered(view, 10, (name, does, isAt) => rowOf(columns - 1, isAt ? [[accent, `${own("❯ ⬢")}  ${name} ${does}`]] : [["", "  "], [grey, own("⬢  ")], ["", name], [grey, ` ${does}`]], true) + sgr(isAt ? accent : grey, own(isAt ? "█" : "│")));
      const edge = look("61;66;74", own("─".repeat(columns))), signed = behind(rows, look("0;180;255", "❯ "), "  "), boxed = (row: string): string => padded(row, columns - 5);
      return [...over, "", ...card.map((row) => look("105;220;158", row)), ...{
        band: [`${works ? look("0;180;255;48;2;15;18;22", " ⠸ 1s") : sgr(`38;2;${faint};48;2;15;18;22`, ` ${own("π")}`)}${look("42;48;56;48;2;15;18;22", " > ")}${what}`, ...behind(rows, look("0;180;255", "╰─ "), look("0;180;255", "   ")), ...list, ""],
        box: [`${look("61;66;74", own("╭── "))}${look(faint, own("π"))} > ${what}${look("61;66;74", own("───╮"))}`, ...rows.slice(0, -1).map((row) => `${own("│")}  ${boxed(row)} ${own("│")}`), `${look("61;66;74", own("╰─ "))}${boxed(rows.at(-1)!)}${look("61;66;74", own("─╯"))}`, ...list],
        claude: [edge, ...signed, edge, ...list, foot], pi: [edge, ...rows.map((row) => ` ${row}`), edge, ...list, foot], borderless: [...signed, ...list, foot], rule: [edge, ...signed, ...list, "", foot],
        field: [...rows.map((row) => `▐ ${padded(row, columns - 3)}▌`), ...list, "", foot], rail: [...rows.map((row) => `▎ ${row}`), ...list, "", foot],
      }[shape]];
    },
  };
};

const opencode: Drawing = {
  agent: "opencode", of: "2.2.2",
  line: (held, { columns }) => last(wrapped(text(held, "  ", asOpencode), columns - 9), 6),
  screen(view, held, line) {
    const { columns, over } = view, room = columns - 5, within = (look: string, words: string): string => sgr(`38;2;${look};48;2;30;30;30`, words), beside = (words: string): string => sgr("38;2;255;255;255;48;2;10;10;10", words);
    const row = (words: string, look = "238;238;238"): string => `${beside("  ")}${sgr("38;2;92;156;245;48;2;10;10;10", "┃")}${within("255;255;255", "  ")}${tinted(words, `38;2;${look};48;2;30;30;30`, held && asOpencode(held.paste) && "1;38;2;10;10;10;48;2;245;167;66")}${leftOf(words, "38;2;128;128;128;48;2;30;30;30")}${within("255;255;255", " ".repeat(Math.max(1, room - 2 - Bun.stringWidth(words))))}${beside("  ")}`;
    const who = `${beside("  ")}${sgr("38;2;92;156;245;48;2;10;10;10", "┃")}${within("92;156;245", "  Build")}${within("128;128;128", " · ")}${within("238;238;238", padded("Stub model", room - 10))}${beside("  ")}`;
    // the list has the same box, and a line at its right too
    const bar = sgr("38;2;72;72;72;48;2;10;10;10", "┃"), ground = (isAt: boolean): string => `;48;2;${isAt ? "35;52;75" : "32;32;32"}`;
    const list = offered(view, 10, (name, what, isAt) => `${beside("  ")}${bar}${rowOf(room - 1, [[`38;2;255;255;255${ground(isAt)}`, ` /${name}`], [`38;2;${isAt ? "255;255;255" : "128;128;128"}${ground(isAt)}`, ` ${what}`.padEnd(room)]], true)}${bar}${beside("  ")}`);
    return [...over.map((words) => beside(`   ${words}`)), beside(" "), ...list, row(""), ...line?.rows.map((words) => row(words)) ?? [row('Ask anything… "What is the tech stack of this project?"', "128;128;128")], row(""), who,
      `${beside("  ")}${sgr("38;2;92;156;245;48;2;10;10;10", "╹")}${sgr("38;2;30;30;30;48;2;10;10;10", "▀".repeat(room))}`, beside("  ~/proj   ctrl+p commands"), beside(" ")];
  },
};

/** Its list of commands was never recorded: here it stands in the frame that its list of models has, as its source draws it, xai-grok-pager 1.0.45. */
function grokList(view: View): string[] {
  const edge = "─".repeat(view.columns - 4), list = offered(view, 8, (name, what, isAt) => `    ${rowOf(view.columns - 6, [[isAt ? "1;38;2;225;225;225;48;2;54;54;54" : "38;2;225;225;225;48;2;36;36;36", `${isAt ? "❯" : " "} /${name}`], [`38;2;108;108;108;48;2;${isAt ? "54;54;54" : "36;36;36"}`, `  ${what}`]], true)}  `), many = `${list.length}─`;
  return list.length > 0 ? [`  ${edge.slice(many.length)}${many}  `, ...list, `  ${edge}  `] : [];
}
/** A bar stands beside a line that has more rows than room. */
const grok: Drawing = {
  agent: "grok", of: "1.0.116",
  line: (held, { columns, rows }) => last(wrapped(text(held, "    ", asGrok), columns - 11), Math.max(3, Math.floor(rows * 0.45))),
  screen(view, held, line) {
    const { columns, over } = view, room = columns - 6, side = sgr("38;2;80;80;88", "│"), rows = line?.rows ?? [""], edge = "─".repeat(room);
    const box = rows.map((row, at) => `  ${side}${at === 0 ? " ❯ " : "   "}${tinted(padded(row, room - 5), "38;2;225;225;225", held && asGrok(held.paste) && "38;2;200;200;200;48;2;17;17;17")}${line?.cut && at > 0 ? "█ " : "  "}${side}  `);
    return [...over.map((row) => `     ${row}`), "", ...grokList(view), `  ╭${edge}╮  `, ...box, `  ╰${"─".repeat(room - 8)} Stub ─╯  `, "", line ? "  Enter:send  │  Alt+Enter:newline  │  Shift+Tab:mode  │  Ctrl+x:shortcuts" : "  Shift+Tab:mode  │  Ctrl+x:shortcuts", ""];
  },
};
const grokMinimal: Drawing = {
  agent: "grok", of: "1.0.116 --minimal",
  line: (held, { columns, rows }) => last(wrapped(text(held, "    ", asGrok), columns - 3), rows - 2),
  screen: ({ over }, _, line) => [...over, sgr("2", "minimal · /help"), ...line ? behind(line.rows, "❯ ", "  ") : ["❯"], `Stub${sgr("2", " · ")}${sgr("38;5;4", "auto-review")}${sgr("2", " · ")}1.3k / 100k (1%)${sgr("2", " · ")}ctrl+o transcript`],
};

/** It breaks a row anywhere, and has room for eight: the sign goes with the first. `under`: since 0.23 its status stands under the line. Its list of commands was never recorded: here it stands under all that, with a look as all has that Hermes draws. */
const hermes = (of: string, under: boolean): Drawing => ({
  agent: "hermes", of,
  line: (held, { columns }) => last(wrapped(`❯ ${text(held, "^I", (paste) => { const rows = rowsIn(kept(paste, "")); return rows > 5 || paste.length > 2000 ? `[Pasted text #1: ${rows} lines → /home/me/.hermes/pastes/paste_1_175550.txt]` : null; })}`, columns, true), 8),
  screen(view, _, line) {
    const { columns, over } = view, list = under ? [] : offered(view, 8, (name, what, isAt) => rowOf(columns, [["", " "], [`48;5;${isAt ? 240 : 236}`, `/${name} ${what}`]]));
    const rule = sgr("38;5;173", "─".repeat(columns)), status = `${sgr("38;5;250;48;5;234", " ☤ ")}${sgr("1;38;5;220;48;5;234", "stub")}${sgr("38;5;101;48;5;234", " · 0% · 5s")}`;
    const rows = !line ? [`${sgr("38;5;230", "❯ ")}${sgr("3;38;5;136", "Explain this error and how to fix it")}`] : line.cut ? line.rows : [sgr("38;5;230", "❯ ") + line.rows[0]!.slice(2), ...line.rows.slice(1)];
    return [...over, "", ...under ? [] : [status], rule, ...rows, rule, ...under ? [status] : [], ...list];
  },
});

const agy: Drawing = {
  agent: "agy", of: "1.6.3",
  line: (held, { columns, rows }) => leaving(wrapped(text(held, "    ", (paste) => {
    const all = kept(paste, "\t"), many = rowsIn(all);
    return many > Math.min(15, rows / 2) ? `[Pasted text #1 +${many} lines]` : all.split("\n").some((row) => Array.from(row).length > 1000) ? `[Pasted text #1 ${Array.from(all).length} chars]` : null;
  }), columns - 3), rows - 2),
  screen(view, _, line) {
    const { columns, over } = view, rule = sgr("38;2;218;220;224", "─".repeat(columns)), sign = `${sgr("38;2;66;133;244", ">")} `;
    const list = offered(view, 5, (name, what, isAt) => rowOf(columns, [[isAt ? "38;5;12" : "", `${isAt ? ">" : " "} /${name}`], ["2", `  ${what}`]]), (left) => [sgr("2", `   ↓ ${left} more`)]), keys = list.length > 0 ? ["", sgr("38;5;8", "  ↑/↓ Navigate · enter Select · tab Complete")] : [];
    return [...over.map((row) => `  ${row}`), "", rule, ...behind(line?.rows ?? [""], line?.cut ? "  " : sign, "  "), rule, ...list, ...keys, sgr("38;2;95;99;104", `${list.length > 0 ? "esc to cancel  " : line ? " ".repeat(15) : "? for shortcuts"}        Claude Sonnet 5.5 · low`)];
  },
};

const devin: Drawing = {
  agent: "devin", of: "3000.18.13",
  line: (held, { columns, rows }) => leaving(wrapped(text(held, "    ", () => null), columns - 3), rows - 2),
  screen(view, _, line) {
    const { columns, over } = view, rule = sgr("38;2;72;72;72", "─".repeat(columns)), grey = "38;2;128;128;128";
    // the rest of the first one stands behind what was written of it
    const list = offered(view, 10, (name, what, isAt) => rowOf(columns, [[isAt ? "38;2;238;238;238" : grey, `${isAt ? "┃" : " "} /${name} ${what}`]]), () => [sgr(grey, "  ↓ more")]), begun = line?.rows[0]?.slice(1) ?? "", first = /^\S+/.exec(view.offers?.[0]?.[0] ?? "")?.[0] ?? "", rest = list.length > 0 && begun && first.startsWith(begun) ? sgr(grey, first.slice(begun.length)) : "";
    return [...over, rule, ...line ? behind([...line.rows.slice(0, -1), line.rows.at(-1)! + rest], line.cut ? "  " : "❭ ", "  ") : [`❭ ${sgr("38;2;128;128;128", "Ask Devin to build features, fix bugs, or work on your code")}`], rule, ...list.length > 0 ? [sgr(grey, "tab next · shift+tab prev · → accept · esc close"), ...list] : ["SWE-2 Flash Medium"]];
  },
};

const gjc: Drawing = {
  agent: "gjc", of: "0.23.4",
  line: (held, { columns, rows }) => last(wrapped(text(held, "    ", asPi), columns - 7), Math.max(3, rows - 4)),
  screen({ columns, over }, _, line) {
    const look = (words: string): string => sgr("38;2;119;226;248", words), room = columns - 3, sign = `${sgr("38;2;255;106;61", ">")} `;
    const rows = behind(line ? line.rows.map((row) => padded(row, room - 4)) : [sgr("38;2;111;71;67", "Type your message...")], line?.cut ? "  " : sign, "  ").map((row) => `${look("│ ")}${row}${look(" │")} `);
    return [...over, sgr("38;2;255;106;61;48;2;42;21;21", " ⬢ stub · 0.6% / 📁 ~/shop"), `${look(`╭${"─".repeat(room)}╮`)} `, ...rows, `${look(`╰${"─".repeat(room)}╯`)} `];
  },
};

const kimi: Drawing = {
  agent: "kimi", of: "2.11.1",
  line: (held, { columns, rows }) => last(wrapped(text(held, "    ", asPi), columns - 8), Math.max(5, rows - 10)),
  screen(view, _, line) {
    const { columns, over } = view, look = (words: string): string => sgr("38;2;90;90;90", words), room = columns - 4, edge = "─".repeat(room);
    const list = offered(view, 8, (name, what, isAt) => ` ${look("│")}   ${rowOf(room - 3, isAt ? [["38;2;79;168;255", `→ ${name} ${what}`]] : [["", `  ${name}`], ["38;2;107;107;107", ` ${what}`]], true)}${look("│")}`);
    return [...over.map((row) => ` ● ${row}`), "", ` ${look(`╭${line?.cut ? `─ ↑ 29 more ${edge}`.slice(0, room) : edge}╮`)}`, ...(line?.rows ?? [""]).map((row, at) => ` ${look("│")} ${at === 0 ? ">" : " "} ${padded(row, room - 3)}${look("│")}`), ` ${look(`╰${edge}╯`)}`, ...list,
      ` ${sgr("38;2;224;224;224", "stub")}  ${sgr("38;2;136;136;136", "~/shop")}`, ` ${sgr("38;2;224;224;224", "context: 5% (9.3k/195k)")}`];
  },
};

const muse: Drawing = {
  agent: "muse", of: "1.5.5",
  line: (held, { columns, rows }) => leaving(wrapped(text(held, "    ", asCodex), columns - 3), rows - 2),
  screen(view, held, line) {
    const { columns, over } = view, rule = sgr("2;38;2;103;108;116", "─".repeat(columns)), look = (words: string): string => sgr("38;2;90;160;255", words), grey = (words: string): string => sgr("38;2;138;144;152", words);
    const list = offered(view, 7, (name, what, isAt) => rowOf(columns, [["", "  "], [isAt ? "1;38;2;90;160;255" : "38;2;204;211;219", `/${name}`], ["38;2;138;144;152", `   ${what}`]]), (left) => [`  ${sgr("2;38;2;103;108;116", `↓ ${left} more`)}`]);
    return [...over.map((row) => `  ${row}`), "", rule, ...behind((line?.rows ?? [""]).map((row) => tinted(row, "38;2;204;211;219", held && asCodex(held.paste) && "1;38;2;138;144;152")), line?.cut ? "  " : look("❯ "), sgr("38;2;103;108;116", "  ")), ...list, rule, `  ${look("muse-spark-1.3")}${grey(" · ")}${look("low")}${grey(" · ~/shop")}`];
  },
};

const gemini: Drawing = {
  agent: "gemini", of: "0.74.1",
  line: (held, { columns }) => last(wrapped(text(held, "    ", asGemini), columns - 5), 10),
  screen(view, held, line) {
    const { columns, over } = view, ground = (look: string, words: string): string => sgr(`${look}48;2;52;57;66`, words), half = (sign: string): string => sgr("38;2;52;57;66", sign.repeat(columns)), grey = (words: string): string => sgr("38;2;92;99;112", words);
    const rows = line ? line.rows.map((row, at, all) => ground("38;2;198;120;221;", at === 0 ? " > " : "   ") + tinted(row, "38;2;171;178;191;48;2;52;57;66", held && asGemini(held.paste) && "38;2;198;120;221;48;2;52;57;66") + ground(at === all.length - 1 ? "7;" : "", " ") + ground("", padded("", columns - 4 - Bun.stringWidth(row)))) : [ground("38;2;198;120;221;", " > ") + ground("38;2;92;99;112;", padded("  Type your message or @path/to/file", columns - 3))];
    const list = offered(view, 8, (name, what, isAt) => rowOf(columns, [["", " "], [isAt ? "38;2;152;195;121;48;2;62;74;66" : "38;2;92;99;112", `${name}   ${what}`]]), (_, all) => [` ${sgr("38;5;8", "▼")}`, ` ${sgr("38;5;8", `(1/${all})`)}`]);
    return [...over.map((row) => `  ${row}`), "", sgr("2;38;2;61;66;76", "─".repeat(columns)), ` ${grey("Shift+Tab to accept edits")}`, half("▄"), ...rows, half("▀"), ...list, ` ${grey("workspace (/directory)      sandbox      /model")}`, ` ${sgr("38;2;171;178;191", "~/shop      no sandbox      Auto")}`];
  },
};

/** Its box stands in the midst of its first screen. Whether it folds a long paste is recorded nowhere: here it draws every row. */
const dsh: Drawing = {
  agent: "dsh-tui", of: "0.19.0", isLow: true,
  line: (held, { columns }) => last(wrapped(text(held, "    ", () => null), Math.min(columns - 4, 72) - 6)),
  screen(view, held, line) {
    const { columns, over } = view, room = Math.min(columns - 4, 72) - 2, frame = (words: string): string => sgr("38;2;171;194;236", words), grey = (words: string): string => sgr("38;2;85;96;111", words), side = " ".repeat(Math.floor((columns - room - 2) / 2)), hint = "Say something, or type / for commands…";
    const list = offered(view, 8, (name, what, isAt) => `${side}${grey("│")}${rowOf(room, [["", " "], [isAt ? "1;38;2;171;194;236" : "", `${isAt ? "❯" : " "} ${name}`], [isAt ? "38;2;171;194;236" : "", what]], true)}${grey("│")}`);
    // a `/` takes the place of the sign
    const sign = held?.paste.startsWith("/") && !held.before ? "⌘" : "❯", rows = line ? behind(line.rows, `${sign} `, "  ") : [`❯ ${grey(hint)}`];
    return [...over, "", ...list.length > 0 ? [side + grey(`╭─ commands · ${list.length} items ${"─".repeat(Math.max(0, room - 23))}╮`), ...list, side + grey(`╰${"─".repeat(room)}╯`)] : [], side + frame(`╭${"─".repeat(room)}╮`),
      ...rows.map((row) => `${side}${frame("│ ")}${line ? padded(row, room - 2) : row + " ".repeat(Math.max(0, room - 4 - hint.length))} ${frame("│")}`), side + frame(`╰${"─".repeat(room)}╯`), `${side}  ${grey("claude-haiku-5-5  ·  standard  ·  Workspace read/write")}`, grey("  ~/shop      dsh-tui v0.19.0")];
  },
};

export const DRAWINGS: readonly Drawing[] = [
  claude("2.1.358", false), claude("2.1.354 on the whole screen", true), codex("0.180.0", true), codex("0.179.0 on a ground of its own", false), pi, omo, omp("18.14.0", "107;114;128", false), omp("19.4.5", "141;148;163", true),
  omp("18.18.3 with a cursor of its own", "107;114;128", false, "▏"), omp("19.4.5 at work", "141;148;163", true, "", "band", true),
  // somebody may set these. They were recorded empty only: further rows, and a list, are drawn here as its default shape has them
  ...(["box", "claude", "pi", "borderless", "rule", "field", "rail"] as const).map((shape) => omp(`18.14.0 as ${shape}`, "107;114;128", false, "", shape)),
  ...(["band", "box", "claude", "pi", "borderless", "rule", "field", "rail"] as const).flatMap((shape) => Object.entries(SIGNS).map(([name, signs]) => omp(`19.4.5 as ${shape} with ${name}`, "141;148;163", true, "", shape, false, signs))),
  opencode, grok, grokMinimal, hermes("0.21.5", false), hermes("0.23.6", true), agy, devin, dsh, gjc, kimi, muse, gemini,
];
