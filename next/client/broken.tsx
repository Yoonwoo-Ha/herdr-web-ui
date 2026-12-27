import { Menu } from "lucide-react";
import { useState } from "react";
import { broken } from "./broken-words.ts";
import { copy } from "./copy.ts";
import { TOOL } from "./parts.tsx";
import { HOME, today } from "./way.ts";
import { t } from "./words.ts";

export interface BrokenProps {
  /** The list or a screen, or nothing of the page is left. */
  as?: "list" | "screen" | "page" | undefined;
  /** Draws it anew; the page is loaded anew. */
  again?: () => void;
  error: unknown;
}

/** What somebody who reports it can send along, without the address of their PC and what it is called there. */
const detailsOf = (error: unknown): string => [
  String(error), error instanceof Error ? error.stack?.replace(`${String(error)}\n`, "") : "", `Path: ${location.pathname}`, `Browser: ${navigator.userAgent}`,
].filter(Boolean).join("\n").replaceAll(location.origin, "").replace(/\/(pc|s)\/[^/\s:?]+/g, "/$1/…");

/** Says that a part could not be drawn. Who writes to us about it can say what the mistake was, also from a phone. */
export function Broken({ as, again, error }: BrokenProps) {
  const page = as === "page", [copied, setCopied] = useState<boolean | null>(null);
  const body = <div className="m-auto min-h-0 max-w-full overflow-y-auto p-8 text-center text-sm text-dim">
    <p role="alert" className={page ? "font-semibold text-strong" : ""}>{page ? `${broken.page} ${broken.runs}` : broken.part}</p>
    <p className="mt-1 font-mono text-xs break-words">{String(error)}</p>
    <button type="button" className="mt-2 min-h-11 px-3 font-medium text-accent" onClick={page ? () => location.reload() : again}>{page ? broken.reload : t.tryAgain}</button>
    {page && <button type="button" className="mt-2 min-h-11 px-3 font-medium text-accent" onClick={() => void copy(detailsOf(error)).catch(() => false).then(setCopied)}>{copied === null ? broken.details : copied ? broken.copied : broken.not}</button>}
  </div>;
  if (as === "list") return <div className="flex h-full bg-chrome">{body}</div>;
  // on a phone the way back went with it
  if (as === "screen") return <main className="pane flex h-full flex-col bg-panel pt-safe"><p className="px-safe-3 wide:hidden"><a className={`back ${TOOL}`} href={`${HOME}/`} aria-label={t.back}><Menu size={18} /></a></p>{body}</main>;
  // `data-broke` tells the shell that it shows nothing of use (next/bridge/boot.ts)
  if (page) return <main data-broke className="flex h-full flex-col bg-panel">{body}<a className="mx-auto mb-[calc(2rem+env(safe-area-inset-bottom,0px))] flex min-h-11 items-center px-3 text-sm text-accent" href={today()}>{t.openInOld}</a></main>;
  return body;
}
