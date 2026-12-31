import katex from "katex";
import "./copy-maths.ts";
import "katex/dist/katex.min.css";
import { type ReactNode, useMemo } from "react";
import { shows } from "../used.ts";
import { isWild } from "./formula.ts";

/** Deeper in braces than anybody writes: KaTeX has a second and more to read thousands of them, and the page stands still. */
const DEEP = 100, LONGEST = 4_000;
function tooMuch(tex: string): boolean {
  if (tex.length > LONGEST || isWild(tex)) return true;
  let depth = 0;
  for (const sign of tex.replace(/\\./gs, "")) if (sign === "{") { if (++depth > DEEP) return true; } else if (sign === "}" && depth > 0) depth--;
  return false;
}

/**
 * A formula, or `written` where it is none that KaTeX knows. KaTeX makes signs and lines out of it and escapes all else;
 * as it trusts nobody by default, links, pictures and classes in it are refused. `maxSize`: nothing in it covers the page.
 */
export function Maths({ tex, block, written }: { tex: string; block: boolean; written: ReactNode }) {
  const html = useMemo(() => {
    // Korean in a formula is fine
    try {
      const html = tooMuch(tex) ? null : katex.renderToString(tex, { displayMode: block, strict: "ignore", maxSize: 30, maxExpand: 500 });
      // it has no bound for what is moved the other way
      return html && /:-?(?:\d{3,}(?:\.\d+)?|[\d.]+e\+?\d+)em/.test(html) ? null : html;
    } catch { return null; }
  }, [tex, block]);
  if (html === null) return <>{written}</>;
  return <span {...shows("formula")} className={block ? "block max-w-full overflow-x-auto overflow-y-hidden overscroll-x-contain py-1" : "maths"} dangerouslySetInnerHTML={{ __html: html }} />;
}
