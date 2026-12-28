import * as z from "zod/mini";
import type { CollieAbout } from "../protocol/v1.ts";

/** Why nothing was begun: its program is not on this PC, nobody is signed in with it, or something that it reads at its start is no file of its own; it is too old for what is asked of it, goes by other rules than it was told, or has tools that Ovis does not know. */
export type Missing = "not_installed" | "signed_out" | "linked" | "too_old" | "other_rules" | "other_tools" | "lacks";
/** What is said to something that it asks for. */
export type Reply = { behavior: "allow"; updatedInput?: Record<string, unknown> } | { behavior: "deny"; message?: string };
/** It asks whether it may use this tool; or, with its own tool for that, what the person thinks. */
export type Ask = z.infer<typeof Asked>;
export const Asked = z.object({ id: z.string(), use: z.optional(z.string()), tool: z.string(), input: z.record(z.string(), z.unknown()), description: z.optional(z.string()), asked: z.number(), /** Ovis does it itself once somebody says yes, and gives what came of it to this call. */ call: z.optional(z.union([z.string(), z.number()])) });
/** It called Ovis's own tool. `call`: what the answer to it is given for. */
export interface Call { request: string; call: string | number; use: string | undefined; tool: string | undefined; input: unknown }

/** What a line that it said comes to. */
export type Heard =
  /** Why it did not begin. `lost`: that conversation is not there any more. */
  | { is: "why"; why: Missing | "lost" | "failed" | undefined }
  /** A turn has begun, in this conversation. */
  | { is: "begins"; session: string | undefined; /** Where that has its record, as far as it says so itself. */ record?: string | undefined }
  /** It is at another message of its own; it begins with words there; there are more of them; and these are whole. */
  | { is: "message"; id: string | undefined } | { is: "words" } | { is: "more"; text: string } | { is: "whole" }
  | { is: "signedOut" }
  | { is: "asks"; ask: Omit<Ask, "asked"> }
  | { is: "calls"; call: Call }
  /** Something that Ovis says to it by itself, whatever it is at. */
  | { is: "wants"; line: object }
  /** It asks that no longer; without an `id` whatever was said yes to and has not come yet holds no more. */
  | { is: "takesBack"; id: string | undefined }
  /** It has heard Ovis's own request. */
  | { is: "heard"; id: string }
  /** These uses of tools are over. */
  | { is: "used"; uses: readonly (string | undefined)[] }
  | { is: "over" };

/** How Ovis speaks with the program of an agent that has no screen (./channel.ts): what it is started with, and what its lines mean. */
/** Where programs lie that a shell without the person's own settings may not find, beside the `places` of each agent. */
export const USUAL_PLACES = ["/usr/local/bin", "/opt/homebrew/bin"] as const;
export interface Speaks {
  /** As ../agents/ calls it, and the command that starts it. */
  readonly id: string;
  /** What it is called where one is chosen. */
  readonly name: string;
  /** Where it lies beside what the shell knows, as the shell writes that. */
  readonly places: readonly string[];
  /** Whether it can be used by whoever this is: a command of the shell, by what it ends with (`whyNot`). */
  readonly signedIn: string;
  /** What that says is the first that is heard of a start, and has nothing in it that is not to be written down. */
  readonly isTold?: true;
  /** What it is started with, as the shell reads it: `$D` is `folder`, that of this start, which has `files` in it. `closed`: what it reads nowhere, a pattern each. */
  start(closed: readonly string[], session: string | null, folder: string): { files: Readonly<Record<string, string>>; with: string; /** What the shell does first. */ before?: string; /** What the voice of this start is to say of it. */ told?: object; /** Which tools it has that it may not have: nothing goes to it before that is known. */ counts?: { found: Promise<string[]>; end: () => void } };
  /** Which of ./collie-looks.ts it is given, as it has no such tools of its own. */
  readonly looks?: readonly string[];
  /** A question by the way can be asked of a copy of it, which does no more than it may itself. */
  readonly hasAside?: true;
  /** Ovis runs commands for it: ./collie-runs.ts. */
  readonly runs?: true;
  /** Whether this file is the record of that conversation. */
  isRecord(path: string, session: string): boolean;
  /** Whether these lines of a record have `text` as words of that message: the same may stand in them elsewhere, as where the person asks to have it said. */
  hasSaid(record: string, message: string, text: string): boolean;
  /** Whether its tools are counted as it starts: one that began while Ovis ended is begun anew then. */
  readonly isCounted: boolean;
  /** Whether one was started with all of these closed. `read`: what is in a file of its start. */
  isShut(closed: readonly string[], read: (file: string) => string): boolean;
  /** What is written into its home for it at each start. `memory`: what it wrote down there itself. */
  home(about: Pick<CollieAbout, "name" | "about"> | undefined, memory: string): Readonly<Record<string, string>>;
  /** All that it reads in its home by itself, or takes its settings from, and how the folders among that begin. */
  readonly reads: readonly string[]; readonly readsIn: string;
  /** Whether it ended as that conversation is not there any more, by what it wrote as its errors. */
  isLost(errors: string): boolean;
  /** What speaks with one start of it. `kept`: what the one before this Ovis had for `kept` at this place in what it says. */
  voice(kept?: unknown): Voice;
}
/** What it knows by itself, as which thread and turn it is in, comes from the lines that it hears alone, so that they can be read again. An id in here is what it made of the one in the line, and nobody else's to read. */
export interface Voice {
  /** What another one has to know to go on here, as JSON has it. */
  readonly kept: unknown;
  /** The first lines that are said to it. Once all is done that has to be before a message, by what it `wants` in between, `id` is `heard`. */
  hello(id: string, start: { session: string | null; home: string; told: object }): readonly object[];
  says(text: string): object;
  /** Ends its turn; nothing where it says that itself, once the turn has a name. */
  stops(id: string): readonly object[];
  answers(id: string, reply: Reply): object;
  /** What came of a call. */
  tells(call: Pick<Call, "call"> & Partial<Call>, text: string, isError: boolean): object;
  hears(line: string): readonly Heard[];
}
/** By what `signedIn` ended with. `lacks`: a variable that it asks for is not set. */
export const whyNot = (code: number | null): "signed_out" | "lacks" | "failed" | undefined => code === 0 ? undefined : code === 4 ? "lacks" : code === 5 || code === null ? "failed" : "signed_out";
/** For the shell, whatever is in it. */
export const quoted = (path: string): string => `'${path.replaceAll("'", "'\\''")}'`;
