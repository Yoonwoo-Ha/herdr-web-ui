import { createContext, type ReactNode, useContext, useMemo } from "react";
import { addressIn } from "../address.ts";
import { isLocalPage } from "../box/pages.ts";
import { sessionAt } from "../box/session.ts";
import { use } from "../used.ts";
import type { Token } from "./colours.ts";
import { Drawn, useGaps } from "./drawing.tsx";
import "./code.css";

/** Count only the target of a local web link. Never send the address or the name of a PC. */
export function linkUse(href: string, target: string | null) {
  if (isLocalPage(href)) {
    if (!target) return use("chat_link", "link_local_tab");
    if (target.includes("/web/")) return use("chat_link", "link_local_panel");
  }
  return use("chat_link");
}

/** The address of the box that shows a file or a local page of the PC, as the text names it; null where it has none. `whole`: all of it is the name of a file, also `notes:12`. */
export const BoxAddress = createContext<(named: string, whole?: boolean) => string | null>(() => null);

const BEGINS = /https?:\/\/(?=[\p{L}\d[])|www\.(?=[\w-]+\.[a-z])/giu, GOES_ON = /[^\s<>"'`|\\^{}\p{Cc}]+/uy;
/** Whether one begins at `at`: not in a word or a path, but after the `\n` of a string. Asked here and not in the pattern: Safari before 16.4 reads no file with a lookbehind in it. */
const mayBegin = (text: string, at: number): boolean => { const before = text.slice(Math.max(0, at - 2), at); return /\\[nrt]$/iu.test(before) || !/[\w/.@-]$/iu.test(before); };
/** What a program or a person fills in: `$HOST`, `$(id)`, `%s`, and `{id}` or `<id>` right behind it. */
const FILLED = /\$[\w(]|%(?![\da-f]{2})/i;
/** Nothing that somebody presses is longer. */
const MOST = 2_000;

/** So far the address goes: another one right behind it, but for one in its path or its query, or a bracket that closes what stands around it, is none of it. */
function endOf(run: string): number {
  const next = /[^/=](?=https?:\/\/)/iu.exec(run.slice(1)), end = next ? next.index + 2 : run.length, open: string[] = [];
  for (let i = 0; i < end; i += 1) {
    const sign = run[i]!;
    if (sign === "(" || sign === "[") open.push(sign === "(" ? ")" : "]"); else if ((sign === ")" || sign === "]") && open.pop() !== sign) return i;
  }
  return end;
}

/** The addresses in code or in what a command printed, and where each begins. One that is filled in later or was cut short leads nowhere, and is none. `cut`: the text itself was. */
export function addressesIn(text: string, cut = false): { at: number; address: string }[] {
  const all: { at: number; address: string }[] = [];
  let end = 0;
  BEGINS.lastIndex = 0;
  for (let found = BEGINS.exec(text); found; found = BEGINS.exec(text)) {
    const at = found.index;
    if (!mayBegin(text, at)) continue;
    // those that stand right behind each other end at one place, which thousands of them would each look for
    if (at >= end) { GOES_ON.lastIndex = at; end = at + GOES_ON.exec(text)![0].length; }
    const run = text.slice(at, end);
    BEGINS.lastIndex = end;
    if (run.length > MOST && endOf(run.slice(0, MOST + 1)) > MOST) continue;
    const whole = run.slice(0, endOf(run.slice(0, MOST + 1)));
    // what comes behind may be one too
    BEGINS.lastIndex = at + whole.length;
    if (FILLED.test(whole) || (at + whole.length === end && (text[end] === "{" || text[end] === "<" || (cut && end === text.length)))) continue;
    let address = addressIn(whole), last = address.length;
    while (/[.,:;!?*~([]/.test(address[last - 1] ?? "")) last -= 1;
    address = address.slice(0, last);
    if (!/^(?:…|\.\.\.)/.test(text.slice(at + last, at + last + 3)) && URL.canParse(address.replace(/^www\./i, "https://$&"))) all.push({ at, address });
  }
  return all;
}

/** Text as it is, in its colours where it has some, whose addresses can be pressed. */
export function Linked({ text, tokens = [{ text, type: undefined }], cut = false }: { text: string; tokens?: readonly Token[]; /** More of it is not shown, and its last word may go on there. */ cut?: boolean }) {
  const box = useContext(BoxAddress), gaps = useGaps(text), all: ReactNode[] = [];
  let at = 0, inside: ReactNode[] = [];
  const links = [...useMemo(() => addressesIn(text, cut), [text, cut])];
  for (const { text: whole, type } of tokens) {
    for (let rest = whole; rest;) {
      const link = links[0], end = link ? at < link.at ? link.at : link.at + link.address.length : Infinity, part = rest.slice(0, end - at), key = at;
      const shown = type ? <span key={key} className={`c-${type}`}>{part}</span> : <Drawn key={key} text={part} gaps={gaps} from={at} />;
      (link && at >= link.at ? inside : all).push(shown);
      at += part.length;
      rest = rest.slice(part.length);
      if (!link || at < end || end === link.at) continue;
      const href = link.address.replace(/^www\./i, "https://$&"), here = isLocalPage(href) ? box(href) : sessionAt(href);
      all.push(<a key={`a${link.at}`} {...linkUse(href, here)} className="linked" href={here ?? href} {...here ? {} : { target: "_blank", rel: "noreferrer" }}>{inside}</a>);
      inside = [];
      links.shift();
    }
  }
  return <>{all}</>;
}
