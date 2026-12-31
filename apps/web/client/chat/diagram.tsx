import mermaid from "mermaid";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useNarrow } from "../parts.tsx";
import { boxesOf, coloursOf, rulesOf, wordsLast } from "./diagram-colours.ts";
import { isWild } from "./formula.ts";
import { addressOf, colour, Picture, root, useTheme } from "./picture.tsx";

/** Longer ones stay code: drawing one takes the page with it for as long as it lasts. */
const LONGEST = 20_000, KEPT = 64;
/** The least width of a chat on a PC. A Gantt chart takes the width it is drawn in, and its words shrink with it. */
const WIDTH = 820;

/** What was drawn, by its colours and its words, so that one that comes back into view has its height at once. */
const drawn = new Map<string, string | null>();
let coloured = "", count = 0, turn = Promise.resolve();

/** It is measured in the page, where a picture would fetch what an agent named, and a field pass for one of ours. */
const NO_TAGS = "style form input button select textarea label fieldset dialog img picture source track video audio object embed iframe frame frameset link meta base".split(" ");

/** On a phone a flowchart across the page would shrink until nobody can read it: there it goes down. */
function downwards(code: string): string {
  const lines = code.split("\n");
  let front = false;
  const first = lines.findIndex((line) => { const words = line.trim(); if (words === "---") front = !front; else return !front && words !== "" && !words.startsWith("%%"); });
  if (first >= 0) lines[first] = lines[first]!.replace(/^(\s*(?:flowchart|graph))[ \t]+(?:LR|RL)(?=[ \t]*(?:;|$))/, "$1 TD");
  return lines.join("\n");
}

// before Safari 16.4 nobody can make one: that of a page nobody sees does as well
try { new CSSStyleSheet(); } catch {
  window.CSSStyleSheet = function (): CSSStyleSheet { return document.implementation.createHTMLDocument("").head.appendChild(document.createElement("style")).sheet!; } as unknown as typeof CSSStyleSheet;
}

/** One of its shapes shows a picture from anywhere, and fetches it before anything looks at the drawing. */
class NoImage { decode(): Promise<never> { return Promise.reject(new Error("A diagram shows no picture from elsewhere")); } }

/** The address of a picture of it; null where it is no diagram, or nobody wants it any more. One at a time: Mermaid has one page to measure in, and one set of colours. */
function draw(code: string, key: string, now: string, wanted: () => boolean): Promise<string | null> {
  const done = turn.then(async () => {
    if (drawn.has(key) || !wanted()) return drawn.get(key) ?? null;
    // what an agent wrote sets no rules: `strict` lets no HTML and no click through, and `secure` names what its first lines may not change
    const page = coloured === now ? null : coloursOf((name) => colour(name).slice(0, 7), root.dataset["theme"] !== "light");
    if (page) mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: "base", themeVariables: page, themeCSS: rulesOf(page), c4: boxesOf(mermaid.mermaidAPI.defaultConfig.c4), dompurifyConfig: { FORBID_TAGS: NO_TAGS }, arrowMarkerAbsolute: false, secure: ["arrowMarkerAbsolute", "secure", "securityLevel", "startOnLoad", "maxTextSize", "maxEdges", "suppressErrorRendering", "theme", "themeVariables", "themeCSS", "fontFamily", "altFontFamily", "dompurifyConfig"] });
    coloured = now;
    const desk = document.createElement("div");
    desk.style.cssText = `max-width:${WIDTH}px`;
    document.body.append(desk);
    let picture: string | null = null;
    const images = window.Image;
    window.Image = NoImage as unknown as typeof Image;
    try {
      const { svg } = await mermaid.render(`diagram-${count++}`, code, desk), image = new DOMParser().parseFromString(svg, "text/html").querySelector("svg")!, [, , width, height] = image.getAttribute("viewBox")!.split(/[\s,]+/);
      image.setAttribute("width", width!);
      image.setAttribute("height", height!);
      // a picture takes neither from the page
      image.setAttribute("color", colour("text"));
      image.setAttribute("font-family", "sans-serif");
      wordsLast(image);
      // shown as a picture: whatever got through, a picture runs nothing, fetches nothing and has no way to the page
      picture = addressOf(image);
    } catch { /* it stays code */ } finally { desk.remove(); window.Image = images; }
    // a Gantt chart has a line for today
    if (!/^\s*gantt\b/m.test(code)) {
      if (drawn.size >= KEPT) drawn.delete(drawn.keys().next().value!);
      drawn.set(key, picture);
    }
    return picture;
  });
  turn = done.then(() => {}, () => {});
  return done;
}

/** A Mermaid diagram; `children`, its code, until it is drawn and where it cannot be. */
export function Diagram({ code: written, children }: { code: string; children: ReactNode }) {
  const now = useTheme(), narrow = useNarrow(), much = written.length > LONGEST || isWild(written), code = useMemo(() => narrow && !much ? downwards(written) : written, [narrow, much, written]), key = `${now}\n${code}`;
  const [shown, setShown] = useState<{ key: string; code: string; picture: string | null } | null>(null);
  // the one in the colours before stays until it is drawn in the new ones
  const picture = drawn.get(key) ?? (shown?.code === code ? shown.picture : null), done = much || drawn.has(key) || shown?.key === key;
  useEffect(() => {
    if (done) return;
    let here = true;
    void draw(code, key, now, () => here).then((picture) => { if (here) setShown({ key, code, picture }); });
    return () => { here = false; };
  }, [code, key, now, done]);
  return picture === null ? <>{children}</> : <Picture src={picture} label={/^\s*(?:accTitle|title)\s*:?\s*(.+)$/m.exec(code)?.[1] ?? null}>{children}</Picture>;
}
