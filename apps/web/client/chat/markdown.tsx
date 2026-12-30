import { ChartColumn, CircleDot, CornerLeftUp, GitBranch, GitCommitHorizontal, GitPullRequest, Globe, Info, Lightbulb, type LucideIcon, MessageSquareWarning, OctagonAlert, TriangleAlert } from "lucide-react";
import type { Token, Tokens, TokensList } from "marked";
import { createContext, Fragment, type KeyboardEvent, memo, type ReactNode, type RefObject, useContext, useId, useLayoutEffect, useRef } from "react";
import { addressIn } from "../address.ts";
import { later } from "../later.ts";
import { placed, withoutPart } from "../box/files.ts";
import { isLocalPage } from "../box/pages.ts";
import { sessionAt } from "../box/session.ts";
import { type Site, siteOf } from "../site-hosts.ts";
import { Code } from "./code.tsx";
import { isDrawing } from "./drawing.tsx";
import { fence } from "./fence.ts";
import { FileName } from "./file-name.tsx";
import { type FootnoteNumber, numbersOf } from "./footnotes.ts";
import { Grows } from "./left-open.ts";
import { addressesIn, BoxAddress, Linked } from "./linked.tsx";
import { t } from "./words.ts";
import { isFolder, isPath, pathsIn, sharedEnds } from "./paths.ts";
import { isHtml, partsOf, reader, tokensOf } from "./lexer.ts";
import "../written.css";

/** So far an address in a reply goes. A bracket that closes what stands around it ends it where no more of an address follows, as in `(…/대한민국)에서`; and so does another address that is not in its path, its query or behind its `#`. */
function endIn(raw: string): number {
  const next = /[^/=?#&](?=https?:\/\/)/i.exec(raw.slice(1)), end = next ? next.index + 2 : raw.length, open: string[] = [];
  for (let i = 0; i < end; i += 1) {
    const sign = raw[i]!;
    if (sign === "(" || sign === "[") open.push(sign === "(" ? ")" : "]"); else if ((sign === ")" || sign === "]") && open.pop() !== sign) { if (!/^[\w/?#&=%~+@-]/.test(raw.slice(i + 1, i + 2))) return i; }
  }
  return end;
}
const read = (text: string): ReactNode => inline(reader.Lexer.lexInline(text, reader.defaults));
/** A few words on something that is pressed itself: no link is in them. */
export const Words = ({ text }: { text: string }) => <Within.Provider value>{read(text)}</Within.Provider>;
/** What `Words` shows of it, as one reads it. */
export const textOf = (text: string): string => shownOf(reader.Lexer.lexInline(text, reader.defaults));
const shownOf = (tokens: readonly Token[]): string => tokens.map((token): string => token.type === "image" ? token["text"] || token["href"] : "tokens" in token && token.tokens ? shownOf(token.tokens)
  : token.type === "text" ? plain(token["text"]) : token.type === "codespan" || token.type === "escape" ? token["text"] : token.type === "br" ? " " : token.raw).join("");

// what draws comes with the first thing to draw, and until then its text stands there
const useShots = later(() => import("./shots.tsx"));
const useSites = later(() => import("../sites.ts"));
const useMaths = later(() => import("./maths.tsx")), useDiagram = later(() => import("./diagram.tsx"));
function Formula({ tex, block, written }: { tex: string; block: boolean; written: ReactNode }) {
  const part = useMaths();
  return part ? <part.Maths {...{ tex, block, written }} /> : <>{written}</>;
}
function Diagram({ code, children }: { code: string; children: ReactNode }) {
  const part = useDiagram();
  return part ? <part.Diagram code={code}>{children}</part.Diagram> : children;
}

export const asWritten = (): undefined => undefined;
/** How a file that is read as a page has the HTML in it shown; not in a chat, where a tag stands as it was written: there it is what the words are about. */
export const Html = createContext<AsHtml>(asWritten);
export type AsHtml = (tokens: readonly Token[], show: (token: Token) => ReactNode, make: { linked: typeof linked; pictured: typeof pictured }) => ReactNode | undefined;

/** What stands for a text that was read: its `parts`, and what they are drawn in, which knows its footnotes and what the files it names have in common. `base`: what the names of its places in the page begin with. */
interface Made { drawn: (base: string, parts: ReactNode) => ReactNode; parts: (() => ReactNode)[] }
function drawingOf(tokens: TokensList, html: AsHtml, own: boolean, grows = false, size = Infinity): Made {
  const numbers = numbersOf((each) => { void reader.walkTokens(tokens, each); }, grows), links = JSON.stringify([tokens.links, [...numbers.keys()]]), shared = sharedEnds(filesIn(tokens, own)), all = tokens.map(({ raw }) => raw).join("").toLowerCase();
  // what only says where a link leads is not shown, but for one that no link takes: some write their sources so
  const taken = (token: Token): boolean => token.type === "def" && all.split(`[${token["tag"]}]`).length > 2;
  const show = (token: Token): ReactNode => <Block token={token} links={links} />;
  return { drawn: (base, parts) => <Notes.Provider value={{ base, numbers }}><Shared.Provider value={shared}>{parts}</Shared.Provider></Notes.Provider>, parts: partsOf(tokens, size).map(({ from, to, html: tagged }) => () => {
    const some = tokens.slice(from, to), shown = tagged ? html(some.filter((token) => !taken(token)), show, { linked, pictured }) : undefined;
    return shown === undefined ? some.map((token, i) => !taken(token) && <Fragment key={from + i}>{show(token)}</Fragment>) : shown;
  }) };
}

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  const html = useContext(Html), own = useContext(Own), grows = useContext(Grows), opens = useContext(Labels), base = useId();
  // thousands of quotes in quotes are too deep for the stack; one such answer must not take the chat with it
  try {
    const { drawn, parts } = drawingOf(tokensOf(text, grows, opens), html, own, grows);
    return drawn(base, parts.map((part, i) => <Fragment key={i}>{part()}</Fragment>));
  } catch { return <p className="whitespace-pre-wrap">{text}</p>; }
});

/** So many blocks of a long text are drawn at once: a phone takes a tenth of a second for them. */
export const BLOCKS = 100;
/** What a text that was read elsewhere is drawn from. It is kept with it: the same parts are not drawn anew when another text takes their places one by one. */
const drawings = new WeakMap<TokensList, { html: AsHtml; own: boolean; made: Made }>();
function drawingKept(tokens: TokensList, html: AsHtml, own: boolean): Made {
  const kept = drawings.get(tokens);
  if (kept && kept.html === html && kept.own === own) return kept.made;
  let made: Made;
  try { made = drawingOf(tokens, html, own, false, BLOCKS); } catch { made = { drawn: (_, parts) => parts, parts: [() => <p className="whitespace-pre-wrap">{tokens.map(({ raw }) => raw).join("")}</p>] }; }
  drawings.set(tokens, { html, own, made });
  return made;
}
/** The first `most` parts of a text, and behind them those that stand there still of the one that `was` there (box/reading.ts). Each has a box of its own: the browser goes through all that stand beside a new one. */
export function Drawn({ tokens, most, was }: { tokens: TokensList | null; most: number; was: { tokens: TokensList; most: number } | null }) {
  const html = useContext(Html), own = useContext(Own), base = useId(), now = tokens && drawingKept(tokens, html, own), before = was && drawingKept(was.tokens, html, own);
  // what was wanted in a text is not wanted in the one that takes its place
  useLayoutEffect(() => () => { if (wanted?.place.startsWith(base)) wanted = null; }, [tokens, base]);
  if (!now) return null;
  const all = [...now.parts.slice(0, most).map((part) => ({ part, of: now })), ...before ? before.parts.slice(most, was!.most).map((part) => ({ part, of: before })) : []];
  return <>{all.length === 1 && now.parts.length === 1 ? now.drawn(base, <Part part={all[0]!.part} />)
    : all.map(({ part, of }, i) => <div key={i} className="some" data-was={of === now ? undefined : ""}>{of.drawn(of === now ? base : `${base}was`, <Part part={part} />)}</div>)}</>;
}
const Part = memo(({ part }: { part: () => ReactNode }) => part());

/** The number of a heading among those of a file (box/reading.ts). */
const placeIn = (token: Token): number | undefined => (token as Tokens.Generic)["at"];
/** One paragraph or the like. While a text is written only its last one is drawn anew, and all of them where one more says where the links lead. */
const Block = memo(function Block({ token }: { token: Token; links: string }) {
  try { return block(token); } catch { return <p className="whitespace-pre-wrap">{token.raw}</p>; }
}, (a, b) => a.token.type === b.token.type && a.token.raw === b.token.raw && placeIn(a.token) === placeIn(b.token) && a.links === b.links);

type Show = (token: Token, before?: Token) => ReactNode;
const apart = (tokens: readonly Token[], show: Show): ReactNode => tokens.map((token, i) => <Fragment key={i}>{show(token, tokens[i - 1])}</Fragment>);
const each = (tokens: readonly Token[] | undefined, show: Show): ReactNode => tokens?.some(isHtml) ? <Tagged tokens={tokens} show={show} /> : tokens && apart(tokens, show);
function Tagged({ tokens, show }: { tokens: readonly Token[]; show: Show }) { const shown = useContext(Html)(tokens, show, { linked, pictured }); return shown === undefined ? apart(tokens, show) : shown; }
const blocks = (tokens: readonly Token[]): ReactNode => each(tokens, block);
const inline = (tokens: readonly Token[] | undefined, text = "", before?: Token): ReactNode => tokens ? each(tokens, words) : plain(text).split(/(\[Image #\d+\])/).map((part, at) => at % 2 > 0 ? <Label key={at} written={part} /> : <Fragment key={at}>{pathsIn(part, at > 0 || goesOn(before)).map((part, i) => typeof part === "string" ? part : <OfThePc key={i} path={part.path} />)}</Fragment>);

/** Shows the picture that has this number in a message; null for a number that none has. */
export const Labels = createContext<(n: number) => (() => void) | null>(() => null);
/** The label of a picture, where it stood as the message was written. */
function Label({ written }: { written: string }) {
  const n = Number(/\d+/.exec(written)![0]), open = useContext(Labels)(n);
  return open ? <button type="button" className="label" onClick={open}>{t.image(n)}</button> : written;
}

function block(token: Token): ReactNode {
  switch (token.type) {
    case "space": case "checkbox": return null;
    case "code": { const code = token["text"], { language, title } = fence(String(token["lang"] ?? "")); const plain = <Code {...{ code, language, title }} />;
      // while it is still being written it is only the beginning of one
      if (!/^ {0,3}(```+|~~~+)(?![`~])[^]*\n {0,3}\1[`~]*\s*$/.test(token.raw)) return plain;
      return language === "mermaid" ? <Diagram code={code}>{plain}</Diagram> : language === "math" ? <Formula tex={code} block written={plain} /> : plain; }
    case "chart": return <Chart path={token["path"]} name={token["name"]} title={token["title"]} />;
    case "note": return <Note token={token as Tokens.Generic} />;
    case "maths": return <p className="whitespace-pre-wrap"><Formula tex={token["text"]} block written={token.raw.trimEnd()} /></p>;
    case "heading": { const Heading = `h${Math.min(6, token["depth"] + 2)}` as "h3"; return <Heading data-at={placeIn(token)}>{inline(token.tokens)}</Heading>; }
    case "hr": return <hr />;
    case "blockquote": return quote(token as Tokens.Blockquote);
    case "list": return list(token as Tokens.List);
    case "table": return table(token as Tokens.Table);
    case "paragraph": return isDrawing(token.raw) ? <pre className="overflow-x-auto overscroll-x-contain text-sm/normal"><Linked text={token.raw.trimEnd()} /></pre> : <p>{inline(token.tokens, token["text"])}</p>;
    // the words of a list item
    case "text": return inline(token.tokens, token["text"]);
    default: return <p className="whitespace-pre-wrap">{token.raw.trimEnd()}</p>;
  }
}

/** The numbers of the footnotes of this text, whether each of them is there yet, and what the names of their places in the page begin with. */
const Notes = createContext<{ base: string; numbers: ReadonlyMap<string, FootnoteNumber> }>({ base: "", numbers: new Map() });
/** By note, where somebody last went to it from: a text may name one several times. */
const left = new WeakMap<HTMLElement, HTMLElement>();
function goTo(place: HTMLElement | null): void {
  place?.scrollIntoView({ block: "nearest" });
  place?.focus({ preventScroll: true });
}
/** Where somebody wants to go in a long text of which that part is not drawn yet, until it is, or they do something else. `from`: the number they pressed. */
let wanted: { place: string; from?: HTMLElement } | null = null;
// a screen reader presses without a finger or a key: its click comes here before it is heard where it was meant
for (const kind of ["wheel", "pointerdown", "keydown", "click"]) addEventListener(kind, () => { wanted = null; }, { capture: true, passive: true });
/** The name of the place where the first number of a note stands. */
const numberOf = (place: string): string => `${place} number`;
/** For what stands at `place`, which may be the one that is wanted. */
function useWanted<T extends HTMLElement>(place: string | null): RefObject<T | null> {
  const here = useRef<T>(null);
  useLayoutEffect(() => {
    if (place === null || wanted?.place !== place || !here.current) return;
    if (wanted.from) left.set(here.current, wanted.from);
    wanted = null;
    goTo(here.current);
  }, [place]);
  return here;
}
/** What leads to another place in the same text. It has no address, which would be one of this page: the browser and the menus of links have nothing to open or to copy there. */
const leads = (act: (from: HTMLElement) => void) => ({ tabIndex: 0, onClick: ({ currentTarget }: { currentTarget: HTMLElement }) => act(currentTarget), onKeyDown: (event: KeyboardEvent<HTMLElement>) => { if (event.key !== "Enter" || event.nativeEvent.isComposing) return; event.preventDefault(); act(event.currentTarget); } });
/** A number that leads to its note, once that has come. What is copied is what was written. */
function NoteRef({ id, raw }: { id: string; raw: string }) {
  const { base, numbers } = useContext(Notes), found = numbers.get(id), place = `${base}${found?.n}`, here = useWanted<HTMLAnchorElement>(found?.isThere ? numberOf(place) : null);
  if (useContext(Within) || !found) return raw;
  const { n, isThere } = found;
  return <a ref={here} className="footnote-ref" data-name={n} {...isThere && { role: "doc-noteref", "aria-label": t.footnote(n), "data-note": place, ...leads((from) => { const note = document.getElementById(place); if (!note) { wanted = { place, from }; return; } left.set(note, from); goTo(note); }) }}><span className="whole">{raw}</span></a>;
}
/** The note, where it was written. One that nothing names stands as it is. */
function Note({ token: { id, head, tokens = [] } }: { token: Tokens.Generic }) {
  const { base, numbers } = useContext(Notes), n = numbers.get(id as string)?.n, place = `${base}${n}`, [first, ...rest] = tokens, isText = first?.type === "paragraph", here = useWanted<HTMLDivElement>(n === undefined ? null : place);
  const mark = n === undefined ? head as string : <span className="footnote-n" data-name={`${n}.`}><span className="whole">{head}</span></span>;
  const back = n !== undefined && <> <a role="doc-backlink" className="footnote-back" aria-label={t.toFootnote(n)} {...leads((back) => {
    // the text may be another one by now, and the number they came from one that stands there still of the one before
    const from = left.get(back.closest<HTMLElement>(".footnote")!), number = from?.isConnected && from.dataset["note"] === place ? from : document.querySelector<HTMLElement>(`[data-note="${CSS.escape(place)}"]`);
    if (number) goTo(number); else wanted = { place: numberOf(place) };
  })}><CornerLeftUp aria-hidden /></a></>;
  return <div ref={here} className="footnote" {...n !== undefined && { id: place, tabIndex: -1 }}><p>{mark}{isText && inline(first.tokens, first["text"])}{back}</p>{blocks(isText ? rest : tokens)}</div>;
}

/** A page that an agent made to be looked at; a press opens it. */
function Chart({ path, name, title }: { path: string; name: string; title: string | null }) {
  const file = useContext(BoxAddress)(path), inside = <><ChartColumn size={18} className="flex-none text-accent" /><span className="min-w-0 flex-1"><b className="block truncate text-sm font-semibold text-strong">{title ?? name}</b>{title && <small className="block truncate text-xs text-dim">{name}</small>}</span></>;
  const look = "my-2 flex min-h-13 w-full max-w-112 items-center gap-3 rounded-lg border border-hair bg-frame px-3 py-2";
  return file === null ? <div className={look} title={path}>{inside}</div> : <a className={`${look} no-underline! hover:border-line-strong`} href={file} title={path}>{inside}<span className="flex-none text-xs font-medium text-accent">{t.chartOpens}</span></a>;
}

/** GitHub's boxes: a quote that begins with `[!NOTE]` and the like. */
const TOLD: Record<string, [LucideIcon, string, string]> = {
  note: [Info, "text-accent", "border-accent bg-accent-soft"], tip: [Lightbulb, "text-done", "border-done bg-done-soft"], important: [MessageSquareWarning, "text-strong", "border-line-strong bg-raised"],
  warning: [TriangleAlert, "text-working", "border-working bg-working-soft"], caution: [OctagonAlert, "text-blocked", "border-blocked bg-blocked-soft"],
};
function quote({ tokens }: Tokens.Blockquote): ReactNode {
  const [first, ...rest] = tokens, [head, ...said] = first?.type === "paragraph" ? first.tokens! : [];
  const [marker, kind = ""] = /^\[!(note|tip|important|warning|caution)\](?:\s+|$)/i.exec(head?.type === "text" ? head.raw : "") ?? [], [Icon, tint, box] = TOLD[kind.toLowerCase()] ?? [];
  if (marker === undefined || !Icon) return <blockquote>{blocks(tokens)}</blockquote>;
  // the line ends behind it, or its words go on
  const after = head!.raw.slice(marker.length), words = after ? [{ ...head!, raw: after, text: after }, ...said] : said[0]?.type === "br" ? said.slice(1) : said;
  return <div role="note" className={`rounded-r-md border-l-3 px-3 py-2 ${box}`}><p className={`mb-1 flex items-center gap-1.5 text-xs font-semibold ${tint}`}><Icon size={14} className="flex-none" />{t.told[kind.toLowerCase() as "note"]}</p>{words.length > 0 && <p>{inline(words)}</p>}{blocks(rest)}</div>;
}

function list({ ordered, start, items }: Tokens.List): ReactNode {
  // a person who answers `1.` and `3.` means these; `1. 1. 1.` leaves the counting to who shows it
  const numbers = items.map(({ raw }) => parseInt(raw.trimStart(), 10)), counts = numbers[1] !== numbers[0];
  const rows = items.map((item, i) => <li key={i} value={ordered && counts ? numbers[i] || undefined : undefined} className={item.task ? "task" : undefined}>
    {item.task && <input type="checkbox" aria-label={plain(item.text).trim().slice(0, 200)} checked={item.checked ?? false} readOnly disabled />}
    {blocks(item.tokens)}
  </li>);
  // room for its widest number
  return ordered ? <ol start={start === "" ? 1 : start} style={{ paddingLeft: `max(1.25rem, ${String((start || 1) + items.length - 1).length + 2}ch)` }}>{rows}</ol> : <ul>{rows}</ul>;
}

/** Only in the cell of a table, which has no other way to begin a line. */
const InCell = createContext(false);
const Break = ({ raw }: { raw: string }) => useContext(InCell) ? <br /> : raw;
export const isBreak = ({ type, raw }: Token): boolean => type === "html" && /^<br\s*\/?>$/i.test(raw);
const useFoot = later(() => import("./foot.tsx"));
function Copies({ of }: { of: Tokens.Table }) {
  const part = useFoot();
  return <div className="mt-1 flex min-h-6 items-center justify-end gap-1 text-xs text-dim opacity-0 select-none group-focus-within/table:opacity-100 group-hover/table:opacity-100 touch:min-h-11 touch:opacity-100">{part && <part.TableCopies table={of} />}</div>;
}
function table(all: Tokens.Table): ReactNode {
  const { header, rows } = all;
  const cell = (Cell: "th" | "td") => ({ tokens, align }: Tokens.TableCell, i: number) => <Cell key={i} style={align ? { textAlign: align } : undefined}><InCell.Provider value>{inline(tokens)}</InCell.Provider></Cell>;
  return (
    <div className="group/table"><div className="overflow-x-auto overscroll-x-contain rounded-lg border border-hair bg-frame"><table>
      <thead><tr>{header.map(cell("th"))}</tr></thead>
      <tbody>{rows.map((row, i) => <tr key={i}>{row.map(cell("td"))}</tr>)}</tbody>
    </table></div><Copies of={all} /></div>
  );
}

/** Whether it is nothing but the address of a page: not one that is an example, with `:id`, `[slug]` or `*` in its path. */
const isAddress = (text: string): boolean => /^https?:/i.test(text) && !/\s|^[^?#]*(?:\/:[a-z]|[[*])/i.test(text) && addressesIn(text)[0]?.address === text;
function words(token: Token, before?: Token): ReactNode {
  switch (token.type) {
    case "text": return inline(token.tokens, token["text"], before);
    case "noteRef": return <NoteRef id={token["id"]} raw={token.raw} />;
    case "maths": return <Formula tex={token["text"]} block={false} written={token.raw} />;
    case "escape": return token["text"];
    case "cited": return <Cited path={token["path"]}>{inline(token.tokens)}</Cited>;
    case "strong": return <strong>{inline(token.tokens)}</strong>;
    case "em": return <em>{inline(token.tokens)}</em>;
    case "del": return <del>{inline(token.tokens)}</del>;
    case "codespan": { const code = <code>{token["text"]}</code>; return isLocalPage(token["text"]) || isAddress(token["text"]) ? <Link href={token["text"]} written={token["text"]} code>{code}</Link> : isNamed(token["text"]) ? <OfThePc path={token["text"]} within={code} /> : code; }
    case "br": return <br />;
    // the list draws its own
    case "checkbox": return null;
    case "image": return pictured(token["href"], token["text"]);
    case "link": {
      // an address that stands there as it is takes along what a sentence goes on with right behind it
      const own = token.raw === token["text"] ? addressIn(token.raw.slice(0, endIn(token.raw))) : token.raw;
      if (own !== token.raw) return <>{read(own)}{read(token.raw.slice(own.length))}</>;
      return linked(token["href"], inline(token.tokens), token["text"]);
    }
    default: return isBreak(token) ? <Break raw={token.raw} /> : token.raw;
  }
}

const pictured = (href: string, label: string): ReactNode => <Image href={href} label={label}><Link href={href} written={label}>{label || href}</Link></Image>;
const linked = (href: string, words: ReactNode, written?: string): ReactNode => <Link href={href} written={written}><Within.Provider value>{words}</Within.Provider></Link>;
/** One of this PC, or one that is written there whole. Of one elsewhere `children` is the link: loading it would tell its server who reads. */
function Image({ href, label, children }: { href: string; label: string; children: ReactNode }) {
  const address = useContext(PictureAddress), path = pathIn(href), inside = useContext(Within);
  const url = inside ? null : /^data:image\/(?:png|jpeg|gif|webp);base64,/i.test(href) ? href : path === null ? null : address(path), part = useShots(url !== null);
  return part && url ? <part.Shot url={url} label={plain(label)} look="h-auto max-w-full" whole>{children}</part.Shot> : <>{children}</>;
}

/** A page of the PC as an agent names it in the target of a link, where a file would stand by itself. */
const PAGE = /^(?:localhost|127(?:\.\d+){3}|0\.0\.0\.0):\d+(?:[/?#]|$)/i;
/** `code`: it stands there in code marks, and is no chip. `written`: its words, where they are nothing but words. Where they do not tell where it leads, `data-to` does (link-tip.tsx). An address of mail has no sign: it is no site. */
function Link({ href: named, written, code = false, children }: { href: string; written?: string | undefined; code?: boolean; children: ReactNode }) {
  const address = useContext(BoxAddress), href = PAGE.test(named) ? `http://${named}` : named;
  if (useContext(Within)) return children;
  if (!isFar(href)) { const path = pathIn(href), name = nameIn(written, path); return path === null ? <span title={href} data-to={href}>{children}</span> : <OfThePc path={name ?? path}>{name === null && children}</OfThePc>; }
  const box = isLocalPage(href) ? address(href) : sessionAt(href);
  const [sign, name] = signOf(href), bare = !code && name && href === written;
  return <a className={sign ? `web ${bare ? "chip" : ""}` : undefined} data-to={href === written ? undefined : href} aria-label={bare ? name : undefined} href={box ?? href} {...box ? {} : { target: "_blank", rel: "noreferrer" }}>{sign}{bare ? <><span data-name={name} /><span className="whole">{href}</span></> : children}</a>;
}

/** It comes a moment after the words. Until then, and where it does not come, the globe stands there, as large as it. */
function SiteSign({ of }: { of: Site }) {
  const sign = useSites()?.signOf(of);
  return sign ? <i aria-hidden className="site" style={sign.tint} dangerouslySetInnerHTML={{ __html: sign.svg }} /> : <Globe aria-hidden />;
}
/** The sign before a link, and of an address on GitHub or GitLab the short name that stands for the whole of it. */
function signOf(href: string): [sign: ReactNode, name?: string | undefined] {
  if (/^mailto:/i.test(href)) return [undefined];
  const place = placeOf(href), site = place ? null : siteOf(href);
  if (site) return [<SiteSign of={site} />];
  const [Sign, tint, name] = place ?? [/^https?:\/\/(?:www\.)?(?:gitlab\.com|bitbucket\.org)(?:[/?#]|$)/i.test(href) ? GitBranch : Globe, ""];
  return [<Sign aria-hidden className={tint} />, name];
}
/** What an address on GitHub or GitLab is of; undefined for one that is none of these. */
function placeOf(href: string): [LucideIcon, string, string] | undefined {
  const [, hub, pull, id, commit, lab, merge, number] = /^https?:\/\/(?:www\.)?(?:github\.com\/([\w.-]+\/[\w.-]+)\/(?:(?:(pull)|issues|discussions)\/(\d+)|commit\/([\da-f]{7,40}))|gitlab\.com\/([\w./-]+?)\/-\/(?:(merge_requests)|issues)\/(\d+))\/?(?:[?#].*)?$/i.exec(href) ?? [];
  if (hub) return pull ? [GitPullRequest, "text-done", `${hub}#${id}`] : commit ? [GitCommitHorizontal, "", `${hub}@${commit.slice(0, 7)}`] : [CircleDot, "text-accent", `${hub}#${id}`];
  if (lab) return merge ? [GitPullRequest, "text-done", `${lab}!${number}`] : [CircleDot, "text-accent", `${lab}#${number}`];
  return undefined;
}

/** Where the browser gets a picture of the PC, as the text names it; null where nobody gives one. */
export const PictureAddress = createContext<(named: string) => string | null>(() => null);
/** Whether the PC is there now: what failed is worth another try then. */
export const Live = createContext(true);
/** In the words of a link, which leads where it says and not to a file they name. */
const Within = createContext(false);
/** What the files that this text names have in common at their ends (paths.ts). */
const Shared = createContext("");
/** Whether a person wrote it, who names a file with an `@` before it. */
export const Own = createContext(false);
/** Whether the text behind this may go on with its last word, as where a folder is strong and the rest of its path is not. */
const goesOn = (before: Token | undefined): boolean => before !== undefined && !/^(?:br|checkbox)$/.test(before.type) && !isBreak(before);
/** For the moment in which the browser takes it, a copy shows the whole of what is shortened, and leaves out the time under a reply unless that alone is marked. */
document.addEventListener("copy", () => {
  const { classList } = document.documentElement, marked = getSelection(), around = marked?.rangeCount ? marked.getRangeAt(0).commonAncestorContainer : null;
  classList.toggle("of-foot", !!(around instanceof Element ? around : around?.parentElement)?.closest(".foot"));
  classList.add("copying");
  setTimeout(() => classList.remove("copying", "of-foot"));
}, true);
/** A file or a folder of the PC; a press opens it. `children`: what a link to it says in words of its own; `within`: how it stands in the words of a link. */
function OfThePc({ path, within = path, children }: { path: string; within?: ReactNode; children?: ReactNode }) {
  const own = useContext(Own), whole = askedOf(path, own) ?? path, file = useContext(BoxAddress)(whole), shared = useContext(Shared);
  if (useContext(Within) || askedOf(path, own) === null) return within;
  const said = <>{whole !== path && <span className="whole">@</span>}<FileName path={whole} shared={shared} words={children} /></>;
  const to = children ? whole : undefined;
  return file === null ? <span className="file" title={whole} data-to={to}>{said}</span> : <a className="file" href={file} title={whole} data-to={to} aria-label={children ? undefined : whole}>{said}</a>;
}
/** The file that `@a.ts` means, which only a person says so: elsewhere `@mock.patch` is a word of a program, for which this is null, and `@types/` a folder of that name. */
const askedOf = (path: string, own: boolean): string | null => own ? path.replace(/^@/, "") : /^@[^\\/]*$/.test(path) ? null : path;
const isNamed = (code: string): boolean => isPath(code) || isFolder(code), isFar = (href: string): boolean => /^(?:https?:|mailto:)/i.test(href);
/** A file that is told by the whole of its path, in which nothing is a line. `children`: its name, as it stands in the words of a link. */
function Cited({ path, children }: { path: string; children: ReactNode }) {
  const file = useContext(BoxAddress)(path, true), shared = useContext(Shared), said = <FileName path={path} shared={shared} sure />;
  return useContext(Within) ? children : file === null ? <span className="file" title={path}>{said}</span> : <a className="file" href={file} title={path} aria-label={path}>{said}</a>;
}
/** The path that the words of a link are the name of, `[a.ts:3](/shop/src/a.ts)`; null where they say something of their own. */
function nameIn(written: string | undefined, path: string | null): string | null {
  if (written === undefined || path === null) return null;
  if (!written.trim()) return path;
  const said = placed(written.replace(/^(`+) ?([^]*?) ?\1$/, "$2").replace(/^\.\//, "")), of = placed(path);
  return of.path !== said.path && !of.path.endsWith(`/${said.path}`) ? null : of.line === null && said.line !== null ? `${path}:${said.line}` : path;
}
/** The files that a text names, but for those that its links name in words of their own. */
function filesIn(tokens: Token[], own: boolean): string[] {
  const files: string[] = [];
  void reader.walkTokens(tokens, (token: Token) => {
    const named = token.type === "text" && !token.tokens ? pathsIn(token["text"]) : token.type === "codespan" && isNamed(token["text"]) ? [{ path: String(token["text"]) }] : [];
    for (const part of named) { const path = typeof part === "string" ? null : askedOf(part.path, own); if (path) files.push(path); }
    if (token.type === "link" && !isFar(token["href"])) { const name = nameIn(token["text"], pathIn(token["href"])); if (name) files.push(name); }
    if (token.type === "cited") files.push(token["path"]);
  });
  return files;
}
/** The file that a link leads to; null where it leads elsewhere. */
function pathIn(path: string): string | null {
  // what else has a scheme leads to another program or another PC, and `#part` to a place in the same text; `a.ts:12` is a file
  if (/^(?:(?!file:\/\/(?:localhost)?\/|sandbox:\/(?!\/)|[^:]+\.[a-z\d]+:\d+(?:[:-]\d+)?$)[a-z][a-z\d+.-]+:|#|$)/i.test(path)) return null;
  // Codex writes a file that it made as `sandbox:/mnt/data/a.pdf`
  let plain = withoutPart(path).replace(/^(?:file:\/\/(?:localhost)?|sandbox:(?=\/))/i, "");
  try { plain = decodeURIComponent(plain); } catch { /* a percent sign of its own */ }
  // The viewer would reinterpret an encoded filename suffix as a line number.
  if (/^sandbox:/i.test(path) && (placed(plain).line !== null || /[\p{Cc}\\]/u.test(plain))) return null;
  // file:///C:/a.ts
  return plain.replace(/^\/(?=[a-z]:[\\/])/i, "");
}

/** Text with `&lt;` and the like as the signs they stand for, which the browser knows; the pattern lets no tag through. */
export const plain = (text: string): string => text.replace(/&(?:#\d{1,7}|#x[\da-f]{1,6}|[a-z][a-z\d]{1,31});/gi, (sign) => { field.innerHTML = sign; return field.value; });
const field = document.createElement("textarea");
