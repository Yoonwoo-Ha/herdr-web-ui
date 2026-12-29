/** The HTML in a file that is read as a page, as READMEs have it: a logo in the middle, a row of badges, a table, a part that folds. */
import type { CSSProperties, ReactNode } from "react";
import type { AsHtml } from "../chat/markdown.tsx";
import "./html.css";
import { KEPT, tagsOf } from "./tags.ts";

/** What stands for the parts between the tags. No tag of a file gets that name. */
const HOLE = "x-hole";
/** More than that is made to take the page down, and no README. */
const MOST = 20_000;

/**
 * These parts of a text with the HTML among them, what the rest of them `show` in the places they have in it. The
 * browser reads the tags into a page of its own, which runs and loads nothing, and what is shown is made anew from what
 * that has: no markup of a file comes onto this page. undefined where a part of the text got lost: then all of it stands
 * as it was written.
 */
export const withHtml: AsHtml = (tokens, show, { linked, pictured }) => {
  const shown = new Set<number>(), tags = tagsOf(tokens.map((token) => token.type === "html" ? token.raw : null));
  const { body } = new DOMParser().parseFromString(`<!doctype html><body>${tags.map((made, i) => made?.join("") ?? `<${HOLE} at="${i}"></${HOLE}>`).join("")}`, "text/html");
  if (body.getElementsByTagName("*").length > MOST) return undefined;
  const within = (node: ParentNode): ReactNode => { const all = [...node.childNodes].map(one); return all.length > 0 ? all : null; };
  const one = (node: ChildNode, key: number): ReactNode => {
    if (node.nodeType === Node.TEXT_NODE) return node.nodeValue;
    if (!(node instanceof Element)) return null;
    const name = node.localName, said = (attribute: string): string => node.getAttribute(attribute)?.trim() ?? "", number = (attribute: string): number | undefined => Math.min(1_000, Number.parseInt(said(attribute), 10)) || undefined;
    if (name === HOLE) { const at = Number(said("at")); shown.add(at); return <Hole key={key}>{show(tokens[at]!)}</Hole>; }
    const align = name === "center" ? "center" : /^(?:center|right|left)$/i.exec(said("align"))?.[0].toLowerCase() as "center" | undefined, look = align && { style: { textAlign: align } };
    if (KEPT.has(name)) { const Kept = name as "p"; return <Kept key={key} {...look}>{within(node)}</Kept>; }
    switch (name) {
      case "br": return <br key={key} />;
      case "hr": return <hr key={key} />;
      case "a": return <Hole key={key}>{said("href") ? linked(said("href"), within(node)) : within(node)}</Hole>;
      // a height in percent is a part of none, and counts for nothing in a browser
      case "img": return said("src") && <span key={key} className="sized" style={{ "--w": sizeOf(said("width")), "--h": said("width") || said("height").includes("%") ? undefined : sizeOf(said("height")) } as CSSProperties}>{pictured(said("src"), said("alt"))}</span>;
      case "video": case "audio": { const src = said("src") || (node.querySelector("source")?.getAttribute("src") ?? ""); return <Hole key={key}>{src ? linked(src, src, src) : null}</Hole>; }
      case "input": return said("type") === "checkbox" && (node.hasAttribute("checked") ? "☑" : "☐");
      case "h1": case "h2": case "h3": case "h4": case "h5": case "h6": { const Heading = `h${Math.min(6, Number(name[1]) + 2)}` as "h3"; return <Heading key={key} {...look}>{within(node)}</Heading>; }
      case "ol": return <ol key={key} start={number("start")}>{within(node)}</ol>;
      case "pre": return <pre key={key} className="overflow-x-auto overscroll-x-contain text-sm/normal">{within(node)}</pre>;
      case "details": return <details key={key} className="meant" open={node.hasAttribute("open")}>{within(node)}</details>;
      case "table": return <div key={key} className="overflow-x-auto overscroll-x-contain rounded-lg border border-hair bg-frame"><table>{within(node)}</table></div>;
      case "td": case "th": { const Cell = name as "td"; return <Cell key={key} className="meant" {...look} colSpan={number("colspan")} rowSpan={number("rowspan")}>{within(node)}</Cell>; }
      case "div": case "center": case "section": case "article": case "header": case "footer": case "main": case "nav": case "aside": return <div key={key} className="meant" {...look}>{within(node)}</div>;
      // the others are nothing but what is in them, as `span`, `font` and `picture`
      default: return <Hole key={key}>{within(node)}</Hole>;
    }
  };
  const all = within(body);
  return shown.size === tags.filter((made) => made === null).length ? all : undefined;
};
const Hole = ({ children }: { children: ReactNode }) => <>{children}</>;
const sizeOf = (said: string): string | undefined => { const [, much, part] = /^(\d+(?:\.\d+)?)(%?)/.exec(said) ?? []; return much && `${much}${part || "px"}`; };
