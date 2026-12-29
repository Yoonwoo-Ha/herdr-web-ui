import { Check, Circle, LoaderCircle, X } from "lucide-react";
import { type ReactNode, useContext, useRef } from "react";
import type { Detail } from "../../../../packages/wire/v1.ts";
import { withoutPart } from "../box/files.ts";
import { t } from "./words.ts";
import { type Asked, askedIn, chosenIn, NOTED } from "./asked.ts";
import { CopyButton } from "./code.tsx";
import { isDrawing } from "./drawing.tsx";
import { FileName } from "./file-name.tsx";
import { BoxAddress, Linked } from "./linked.tsx";
import { more as words } from "./more-words.ts";
import { useOpened } from "./left-open.ts";
import { upTo } from "./scroll.ts";

type Given = Detail["given"];
/** Of an answer with more lines than this so many are shown: the first ones, or a few of them and the last where the end tells what came of it. */
const LONG = 30, HEAD = 20, FIRST = 6, LAST = 14, SIGNS = 1_700;
/** The lines of what is drawn stay whole. */
const look = (text: string): string => `px-3 py-2 ${isDrawing(text) ? "overflow-x-auto overscroll-x-contain" : "break-words whitespace-pre-wrap"}`;
/** A command and its answer, or two changes, lie on one ground: the page is seen between them. */
const APART = "border-t-2 border-panel";

/** The file a step worked on, by its whole path, at the head of what it did there. */
function File({ path, more = "" }: { path: string; more?: string }) {
  const address = useContext(BoxAddress)(withoutPart(path)), said = <FileName path={path} words={path} />;
  return <p className="px-3 py-2 break-all">{address === null ? <span className="file">{said}</span> : <a className="file hover:underline" href={address}>{said}</a>}<span className="text-dim">{more}</span></p>;
}

/** What a step shows by its beginning, and by its `end` where it has one: a press shows all of it, and one more only that again. */
function Folded({ name, many, size, end, children }: { /** All of it, for whoever comes back. */ name: string; many: number; /** All of it in letters. */ size: number; end?: ReactNode; children: (open: boolean) => ReactNode }) {
  const [open, setOpen] = useOpened(name), long = many > LONG || size > 6_000, box = useRef<HTMLDivElement>(null);
  const fold = (): void => { setOpen(!open); if (open) upTo(box.current!); };
  return <div ref={box} className="flow-root">{children(open || !long)}
    {long && <button type="button" className="block min-h-8.5 w-full px-3 text-left font-sans text-dim select-none hover:bg-hover hover:text-text touch:min-h-11" aria-expanded={open} onClick={fold}>{open ? t.showLess : many > LONG ? t.allLines(many) : words.allSigns(size)}</button>}
    {long && !open && end}
  </div>;
}
/** A text by its lines. Of a long one the first are shown, and with `ends` a few of them and the last. */
function Long({ of, text, ends = false, children }: { /** What it is of its step: that may have answered what it was given. */ of: "given" | "rest" | "answer"; text: string; ends?: boolean; children?: ReactNode }) {
  const all = text.trimEnd(), lines = all.split("\n"), [head, signs] = ends ? [FIRST, 700] : [HEAD, 4_000], first = lines.slice(0, head).join("\n").slice(0, signs);
  // where its lines are long it begins with the next whole one, or word: a part of a number would be another number
  const end = ends ? lines.slice(-LAST).join("\n") : "", last = end.length > SIGNS ? end.slice(-SIGNS).replace(/^.*\n|^\S*\s/, "") : end;
  // whoever copies over both is told that something stands between them
  return <Folded name={`${of}\n${all}`} many={lines.length} size={all.length} end={last && <pre className={look(last)}><span className="sr-only whitespace-pre">{"…\n"}</span><Linked text={last} /></pre>}>{(open) => {
    const shown = open ? text : first;
    return <><CopyButton text={text} look="float-right mt-1 mr-1 ml-1" /><pre className={look(shown)}>{children}<Linked text={shown} cut={shown.length < text.length && !/\s/.test(text[shown.length]!)} /></pre></>;
  }}</Folded>;
}

type Sign = "+" | "-" | "@" | "";
const Lines = ({ of, lines }: { /** The file, and which change to it. */ of: string; lines: readonly (readonly [Sign, string])[] }) => <Folded name={`${of}\n${lines.map((line) => line.join("")).join("\n")}`} many={lines.length} size={0}>{(open) => <pre className="overflow-x-auto overscroll-x-contain py-2"><div className="w-max min-w-full">{(open ? lines : lines.slice(0, HEAD)).map(([sign, text], i) =>
  <div key={i} className={`px-3 ${sign === "+" ? "bg-done-soft" : sign === "-" ? "bg-blocked-soft" : sign === "@" ? "text-dim" : ""}`}><Linked text={sign === "@" ? text : `${sign || " "} ${text}`} />{"\n"}</div>)}</div></pre>}</Folded>;

/** What became of the lines of a text. Two long ones are told apart by their beginnings and ends alone. */
export function linesOf(before: string, after: string): [Sign, string][] {
  const old = before === "" ? [] : before.replace(/\n$/, "").split("\n"), now = after === "" ? [] : after.replace(/\n$/, "").split("\n");
  let from = 0, end = 0;
  while (from < old.length && from < now.length && old[from] === now[from]) from++;
  while (end < old.length - from && end < now.length - from && old[old.length - 1 - end] === now[now.length - 1 - end]) end++;
  const a = old.slice(from, old.length - end), b = now.slice(from, now.length - end), same = (line: string): [Sign, string] => ["", line], told: [Sign, string][] = old.slice(0, from).map(same);
  if (a.length * b.length > 250_000) told.push(...a.map((line): [Sign, string] => ["-", line]), ...b.map((line): [Sign, string] => ["+", line]));
  else {
    // by how many lines the rest of both have in common
    const common = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
    for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) common[i]![j] = a[i] === b[j] ? common[i + 1]![j + 1]! + 1 : Math.max(common[i + 1]![j]!, common[i]![j + 1]!);
    for (let i = 0, j = 0; i < a.length || j < b.length;) {
      if (i < a.length && j < b.length && a[i] === b[j]) { told.push(same(a[i]!)); i++; j++; }
      else if (i < a.length && (j === b.length || common[i + 1]![j]! >= common[i]![j + 1]!)) told.push(["-", a[i++]!]);
      else told.push(["+", b[j++]!]);
    }
  }
  return [...told, ...old.slice(old.length - end).map(same)];
}

/** Each file of a patch as Codex writes one. */
function Patch({ text }: { text: string }) {
  const files: { path: string; more: string; lines: [Sign, string][] }[] = [];
  let open = false;
  for (const line of text.split("\n")) {
    const [, what, path] = /^\*\*\* (Update|Add|Delete) File: (.+)$/.exec(line) ?? [];
    if (path) { open = true; files.push({ path: path.trim(), more: what === "Update" ? "" : ` (${what!.toLowerCase()})`, lines: [] }); }
    // another one may follow
    else if (/^\*\*\* End Patch/.test(line)) open = false;
    else if (!open) continue;
    // the first place needs no sign that another one begins
    else if (!/^\*\*\* End/.test(line) && !(line.trim() === "@@" && files[files.length - 1]!.lines.length === 0)) files[files.length - 1]!.lines.push(/^[+-]/.test(line) ? [line[0] as Sign, line.slice(1)] : /^(?:@@|\*\*\*)/.test(line) ? ["@", line] : ["", line.slice(1)]);
  }
  return <>{files.map(({ path, more, lines }, i) => <div key={i} className={i > 0 ? APART : ""}><File path={path} more={more} />{lines.some(([, line]) => line) && <Lines of={`${path}|${i}`} lines={lines} />}</div>)}</>;
}

/** The steps of a plan, by how far each is. */
function Plan({ steps }: { steps: readonly Record<string, unknown>[] }) {
  return <ul className="flex flex-col gap-1 px-3 py-2 font-sans text-sm">{steps.map(({ status, content, step, title }, i) => {
    const [Sign, tint, look, said] = status === "completed" ? [Check, "text-done", "text-dim", words.stepIs.done] as const : status === "in_progress" ? [LoaderCircle, "text-accent", "", words.stepIs.now] as const
      : status === "cancelled" ? [X, "text-dim", "text-dim line-through", words.stepIs.dropped] as const : [Circle, "text-dim", "", words.stepIs.open] as const;
    return <li key={i} className={`flex gap-2 ${look}`}><Sign size={13} className={`mt-1 flex-none ${tint}`} /><span><span className="sr-only">{said} </span>{[content, step, title].find((said) => typeof said === "string") as string | undefined}</span></li>;
  })}</ul>;
}

/** Each question with its choices, and what somebody said to it. */
const Questions = ({ asked }: { asked: readonly Asked[] }) => <ol className="flex flex-col gap-3 px-3 py-2 font-sans text-sm">{asked.map((one, i) => {
  const { header, question, options } = one, { labels, own } = chosenIn(one);
  const line = (label: string, chosen: boolean, more?: ReactNode): ReactNode => <li key={label} className={`flex gap-2 ${chosen ? "" : "text-dim"}`}>{chosen ? <Check size={13} className="mt-1 flex-none text-done" /> : <Circle size={13} className="mt-1 flex-none" />}<div className="min-w-0 flex-1 wrap-anywhere">{chosen && <span className="sr-only">{words.answer} </span>}{label}{more}</div></li>;
  return <li key={i}>{header && <p className="text-xs text-dim">{header}</p>}<p className="font-medium wrap-anywhere whitespace-pre-wrap text-strong">{question}</p>
    <ul className="mt-1.5 flex flex-col gap-1">{options.map(({ label, description, preview }) => line(label, labels.includes(label), <>{description && <p className="text-xs text-dim">{description}</p>}{preview && <pre className="mt-1 overflow-x-auto overscroll-x-contain rounded-sm bg-raised p-2 text-xs/normal"><Linked text={preview} /></pre>}</>))}{own && line(own, true)}</ul></li>;
})}</ol>;

/** What a tool was given, the way a person reads it: a command, a change, a question, a plan, a file, or else each thing by its name. null where its line said all of it. `whole`: what came of it stands there too. */
function given(input: Given, summary: string, answer: string, ok: boolean | null): { shown: ReactNode; whole?: boolean } {
  const told = new Set<string>(), named = (names: readonly string[], of: Record<string, unknown> = input): string | undefined => { const name = names.find((name) => typeof of[name] === "string"); if (name !== undefined) told.add(name); return of[name!] as string | undefined; };
  const list = (value: unknown): Record<string, unknown>[] | null => Array.isArray(value) && value.length > 0 && value.every((item) => item !== null && typeof item === "object") ? value as Record<string, unknown>[] : null;
  const patch = [input["patch"], input["patchText"]].find((text): text is string => typeof text === "string" && text.includes("*** ")), around = input["script"];
  // what else the script did has an answer of its own
  if (patch) return { shown: <><Patch text={patch} />{typeof around === "string" && <Long of="given" text={around} />}</>, whole: typeof around !== "string" && ok === true };
  const file = named(["file_path", "path", "filePath", "notebook_path", "target_file", "TargetFile", "AbsolutePath", "Path"]), head = file && <File path={file} />;
  const was = ["old_string", "oldText", "old_str", "oldString", "Target"], is = ["new_string", "newText", "new_str", "newString", "Replacement"];
  const edits = (list(input["edits"]) ?? [input]).filter((edit) => [...was, ...is].some((name) => typeof edit[name] === "string"));
  if (edits.length > 0) return { shown: <>{head}{edits.map((edit, i) => <div key={i} className={i > 0 ? APART : ""}><Lines of={`${file}|${i}`} lines={linesOf(named(was, edit) ?? "", named(is, edit) ?? "")} /></div>)}</>, whole: ok === true };
  const asked = askedIn(input, answer);
  if (asked) return { shown: <Questions asked={asked} />, whole: asked.every(({ answer }) => answer) && !NOTED.test(answer) };
  const steps = list(input["todos"]) ?? list(input["plan"]);
  if (steps) return { shown: <Plan steps={steps} /> };
  // a script says more than the first command it runs
  const script = named(["script"]), command = named(["command", "cmd", "CommandLine"]), content = script === undefined && command === undefined ? named(["content", "file_text", "Content"]) : undefined;
  const others = Object.entries(input).filter(([name, value]) => !told.has(name) && !(name === "description" && value === summary));
  const rest = others.length > 0 && <Long of="rest" text={others.map(([name, value]) => `${name}: ${typeof value === "string" ? value : JSON.stringify(value, null, 1)}`).join("\n")} />;
  if (script !== undefined) return { shown: <><Long of="given" text={script} />{rest}</> };
  if (command !== undefined) return { shown: <><Long of="given" text={command}><span className="mr-2 text-accent select-none" aria-hidden>$</span></Long>{head}{rest}</> };
  return { shown: content !== undefined ? <>{head}<Long of="given" text={content} />{rest}</> : head || rest ? <>{head}{rest}</> : null };
}

/** All of one step: what the tool was given, and what it answered. A change that went well says all there is. */
export function Step({ detail: { given: input, answer }, ok, summary, command }: { detail: Detail; ok: boolean | null; summary: string; command: boolean }) {
  const { shown, whole } = given(input, summary, answer ?? "", ok), said = answer?.trim() && !whole ? answer : null;
  if (!shown && said === null) return <p className="px-3 pb-2 text-xs text-dim">{t.nothingMore}</p>;
  return <div className="mb-2 overflow-hidden rounded-lg bg-code font-mono text-xs/normal forced-colors:border">{shown}{said !== null && <div className={shown ? APART : ""}><Long of="answer" text={said} ends={command || ok === false} /></div>}</div>;
}
