import type { Asked, Claim } from "../agents/agent.ts";
import type { Find, Found as Place, Lined, Lines } from "../wire/old-lines.ts";
import type { Answer, Change, Pane, Pc, Status, Tab, Workspace, Worktree } from "../wire/v1.ts";
import type { Grid, Terminal } from "./terminal.ts";

/**
 * A pane as its runtime has it: what somebody called it, and what its program calls its terminal now. Of these names.ts
 * makes its title. `terminal` is another one where a pane's id was given again, and where its agent was started
 * anew or went to another conversation, as far as the runtime tells.
 */
export type Found = Omit<Pane, "title" | "topic"> & { given: string | null; titled: string | null; /** What its agent told the runtime that it calls the conversation: that and nothing else. */ reported?: string; terminal: string; /** When its terminal was made, where the runtime may give `term` out again. */ made?: number | undefined; /** Where its shell stays while what it runs is in `folder`. */ shellIn?: string | undefined };

/** What a runtime shows now: its workspaces, and their panes, in the order to show them. */
export interface Reading {
  version: string;
  workspaces: Workspace[];
  tabs: Tab[];
  panes: Found[];
  /** By pane with an agent, the mark of its `State`. */
  marks: Map<string, string>;
  /** As in `Pc`, where the runtime knows of it. */
  logout?: Pc["logout"];
  lost?: Pc["lost"];
  front?: Pc["front"];
}

/** What a runtime says now of the agent in one pane. */
export interface State {
  /** The runtime's word for it. */
  agent: string;
  status: Status;
  /** As on the pane: its turn is over, though it calls itself at work. */
  background?: boolean | undefined;
  /** Another one after each change of the status, also where it is blocked again by the time somebody looks. */
  mark: string;
  /** Since when it has this status, where the runtime says so. */
  since: number | null;
  /** What a blocked one is while its line for messages is there, where the runtime knows it better than that it works: one that is to be signed in has finished. */
  otherwise?: Status;
}

/** What is typed: text as one paste, or one key by its name (`enter`, `down`, `esc`, `s`), or a command for a shell, with Enter. */
export type Input = { text: string } | { key: string } | { command: string };

/** What a runtime knows of the program in front of a pane. */
export interface Running {
  folder: string;
  /** The processes in front, the program's own first. herdr-core tells one, and none where a shell script stands before the program. */
  processes: { pid: number; argv: string[] }[];
  /** The conversation its agent reported: an id, or a file. */
  session: string | null;
  /** The hook and the kind of reference it gave, where the runtime tells both. */
  report?: { agent: string; source: string; kind: string; value: string };
  /** As in `Running` of agents/agent.ts, from the host. */
  held?(agent?: string, fresh?: boolean): Claim | Promise<Claim>;
  crowded?(): boolean;
  /** Whether this agent runs there in a command of the person's own, as a sandbox, and keeps its conversations where one without that finds them. From the host too. */
  wrapped?(agent: string): Promise<boolean>;
}

/** Which agent has a pane though no command there says so, as only the host can find out: by what a program notes of itself, or by what runs below the `shell`, where the runtime names that alone. */
export type Owner = (pane: { folder: string; shell: number | null; processes: Running["processes"] }) => Promise<string | undefined>;

/** The program that owns the terminals: herdr 1 (herdr.ts) or herdr-core (core.ts). Nothing else in next/ knows which. */
export interface AgyDisplay {
  path: string;
  identity: string;
  owner: string;
  closed: boolean;
}

/**
 * What an extension of a pane's agent asks in a form of its own, and takes the answer to itself: no key is meant for that, and
 * no status tells of it. `mark`: another one for each time that it asks. `since`: when that was.
 */
export interface Form {
  asked: Asked;
  mark: string;
  since: number;
  /** What became of it. "gone": it does not wait for this any more. "unclear": nobody said whether it was taken. */
  answer(given: Pick<Answer, "options" | "text" | "back">, access?: AbortSignal): Promise<"delivered" | "gone" | "refused" | "unclear">;
}

export interface Runtime {
  readonly kind: Pc["runtime"];
  /** It hands on what a program says of its work in the background. For one that says nothing its record tells that, and where this does not its screen too. */
  readonly tellsBackground?: true;
  /** Its terminals are consoles of Windows, held without a word of which keys a program asks for: a Ctrl+Enter is written as that console has it. */
  readonly console?: true;
  /** The name of the other machine its programs run on: no folder, no record and no process it names is one of this PC. */
  readonly elsewhere?: string;
  /** Runs a program on that machine, as its person, and answers how it ended and what it said, `cut` where that was too much. */
  readonly exec?: (argv: readonly string[]) => Promise<{ code: number | null; out: Buffer; cut: boolean }>;
  /** Puts a file beside a pane on that machine, and answers its path there. */
  readonly put?: (pane: string, name: string, file: Uint8Array, access?: AbortSignal) => Promise<string>;
  read(): Promise<Reading>;
  /** null for a pane without an agent. */
  state(pane: string): Promise<State | null>;
  /** What a pane shows, a line per row with its colours (SGR). The last row is the last one now, wherever somebody scrolled to. */
  screen(pane: string): Promise<string>;
  /** The last lines a pane printed, those above its screen too, wrapped ones joined, without colours. Of a program on the alternate screen, its screen. */
  history(pane: string, lines: number): Promise<string>;
  /** Types at once. When it fails, nobody knows whether the input arrived. `access`: as for a change, nothing is typed once it has ended. `still` throws where nothing is to be typed any more: it is called with the connection there, right before the input goes out. */
  type(pane: string, input: Input, access?: AbortSignal, still?: () => void): Promise<void>;
  /** Whether it can press a key that a person has chosen for something, in the program that is there now: for any other one `type` fails. Without this it can press all. */
  knows?(pane: string, key: string): Promise<boolean>;
  running(pane: string): Promise<Running>;
  /** Read-only identity, checked again after reading. Where nothing proves the conversation
   * that is named there, `names` tells whether it is that of a record: another one it vetoes.
   * Null says only that it cannot be read now, as below a draft or behind a dialog.
   * Undefined means this program has no display identity provider. `listed`: that record as the
   * agent's own list has it, where a link may lead to its folder. */
  displayed?(pane: string, agent: string, pid: number): Promise<({ record: string; listed?: string } | { names(record: string): boolean }) & { check(): Promise<boolean> } | null | undefined>;
  /** A display-only AGY record whose old job is suspended. Never a target for input or an approval. */
  agyDisplay?(pane: string): Promise<AgyDisplay | null>;
  /** The form of an extension that stands in a pane of this agent now, from the host. null where there is none, or nobody vouches for it. */
  form?(pane: string, agent: string): Promise<Form | null>;
  /** Opens its terminal, in the size wanted or the one it has. `take`: from whoever has it open, where the runtime gives it to one only. */
  open(pane: string, wanted: Grid | null, take: boolean): Promise<Terminal>;
  /** Changes the tabs, and answers the pane it made. When it fails, the error says why, for a person. `access` ends when whoever wants it may not any more. */
  change(change: Change, access?: AbortSignal, /** Throws where another one has begun since somebody saw it: asked right before each word of a move. */ still?: () => void): Promise<string | null>;
  /** The checkouts of the repository a workspace is in, or of one inside its folder. */
  worktrees?(workspace: string, repository?: string): Promise<Worktree[]>;
  /** The id it has for a pane itself, where that is not the one it tells. */
  own?(pane: string): string;
  /** The id by which the one is told that the runtime itself has as `own`; none where that is told of another one. */
  told?(own: string): string | undefined;
  /** Whether somebody looks at it who is not here, as far as the runtime tells. Where nobody does it may have the size `wanted` by then. */
  watched(pane: string, wanted: Grid): Promise<boolean>;
  /** Finds a text in all lines of a pane and brings it into view, where a viewer does not have them itself. */
  find?(pane: string, asked: Find, access?: AbortSignal): Promise<Place>;
  /** What a mark in those lines needs that is longer than the screen. */
  lines?(pane: string, asked: Lines, access?: AbortSignal): Promise<Lined>;
  /** Tells everybody on the runtime that the work which ended at `since` was read; false where it keeps no word of that. */
  seen(pane: string, since: number | null): Promise<boolean>;
}

/** What of a text can be pasted: no control character that could end the paste or be a key. */
export const typable = (text: string): string => text.replace(/\r\n?/g, "\n").replace(/[^\P{Cc}\t\n]/gu, "");
/** Text as a terminal hands on a paste: in its marks, and a CR for each line break. */
export const pasted = (text: string): string => `\x1b[200~${typable(text).replaceAll("\n", "\r")}\x1b[201~`;

/** Which terminal is in a pane. herdr-core counts its terminals anew once it was started anew, so that when it was made tells which one is meant. */
export const termOf = ({ id, term, made }: Pick<Found, "id" | "term" | "made">): string => `${term ?? id}${made === undefined ? "" : ` ${made}`}`;

/** What is kept of each workspace, for as long as it is that one: a runtime that was started anew gives its id to another, which has none of its terminals. Where none is named nobody can tell, and it stays. */
export class OfWorkspaces<Kept> {
  #all = new Map<string, { terms: readonly string[]; kept: Kept }>();
  /** `first`: what is kept of one that was not there before. */
  of(id: string, terms: readonly string[], first: () => Kept): Kept {
    const known = this.#all.get(id), isIt = known && (terms.length === 0 || known.terms.length === 0 || terms.some((term) => known.terms.includes(term)));
    const { kept } = isIt ? known : { kept: first() };
    this.#all.set(id, { terms: isIt && terms.length === 0 ? known.terms : terms, kept });
    return kept;
  }
  /** The same of all that are there, by the panes of the runtime. */
  all(workspaces: readonly Pick<Workspace, "id" | "panes">[], panes: readonly Pick<Found, "id" | "term" | "made">[], first: () => Kept): Kept[] {
    const terms = new Map(panes.map((pane) => [pane.id, termOf(pane)])), ids = new Set(workspaces.map(({ id }) => id));
    for (const id of this.#all.keys()) if (!ids.has(id)) this.#all.delete(id);
    return workspaces.map(({ id, panes }) => this.of(id, panes.flatMap((pane) => terms.get(pane) ?? []), first));
  }
}

/** The folder each workspace works in: that of its first terminal, for as long as one of them has it. A tab that is put before the others is no move to another folder. */
export class Homes {
  #kept = new OfWorkspaces<{ folder?: string }>();
  of(workspace: string, terminals: readonly { term: string; folder: string }[]): string {
    const kept = this.#kept.of(workspace, terminals.map(({ term }) => term), () => ({}));
    if (!terminals.some(({ folder }) => folder === kept.folder)) kept.folder = terminals[0]?.folder ?? "";
    return kept.folder!;
  }
}

const SHELL = /^-?(?:(?:ba|z|fi|da|a|k|mk|c|tc|pw|xon|elvi)?sh|powershell|nu|cmd)(?:\.exe)?$/i;
/** The shell a program is, by its name, which has a hyphen before it where somebody logged in to it, as on a Mac; one of them is written in Python. */
export function shellOf(argv: readonly string[]): string | undefined {
  const [first = "", second = ""] = argv.map((word) => word.split(/[\\/]/).at(-1)!);
  return [/^python/.test(first) ? second : first].find((name) => SHELL.test(name))?.replace(/^-/, "");
}
/** What a shell does before it takes the first command, or a setting, stands behind these as a word of its own. To any but fish `-C` is a setting by itself, and what follows it a script. */
const BEFORE = /^(?:--(?:rcfile|init-file)|[-+][oO])$/, BEFORE_FISH = /^(?:--init-command|-C)$/;
/** Whether it is a shell that takes what somebody types, and none that runs a script or a command. */
export function takesCommands(argv: readonly string[]): boolean {
  const words = argv.slice(/python[^\\/]*$/.test(argv[0] ?? "") ? 2 : 1), shell = shellOf(argv), before = shell === "fish" ? BEFORE_FISH : BEFORE;
  return shell !== undefined && words.every((word, at) => /^[-+]/.test(word) && !/^-(?:[a-z]*c$|-command)/.test(word) || before.test(words[at - 1] ?? ""));
}

/** A path's last part, a Windows path's too. */
export const folderName = (path: string): string => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;

/**
 * What a shell calls its terminal: `user@host:~/shop`, or a path. An agent that has not named its own leaves that there.
 * "/review the login" is a task, and "/tmp" may be one: only the pane's own folder tells.
 */
const SHELL_TITLE = /^[^:@\s]+@[^:@\s]+:|^~([\\/]|$)|^\/[^\s/]+\/|^[A-Za-z]:[\\/]/;
export const isShells = (title: string): boolean => SHELL_TITLE.test(title);
