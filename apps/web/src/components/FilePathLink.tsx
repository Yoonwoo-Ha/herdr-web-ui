import { useContext, useEffect, useState, type ReactNode } from "react";

import { splitFilePaths } from "../lib/filePaths.ts";
import { FileNameLookupContext } from "../lib/fileNameLookup.ts";
import { useT } from "../lib/i18n.ts";

export const MARKDOWN_FILE_CLS =
  "markdown-file inline select-text [-webkit-touch-callout:default] p-0 border-0 bg-transparent text-text-strong [text-align:inherit] underline decoration-dotted decoration-text-dim underline-offset-[var(--space-1)] [overflow-wrap:inherit] cursor-pointer focus-visible:text-accent focus-visible:decoration-solid focus-visible:decoration-current hover:text-accent hover:decoration-solid hover:decoration-current [@media(pointer:coarse)]:py-[calc((var(--touch-target)-1lh)/2)] [@media(pointer:coarse)]:my-[calc((1lh-var(--touch-target))/2)] [@media(pointer:coarse)]:touch-manipulation";

const MARKDOWN_FILE_CODE_CLS =
  "is-code no-underline [&_code]:text-text-strong [&_code]:underline [&_code]:decoration-dotted [&_code]:decoration-text-dim [&_code]:underline-offset-[0.2em] focus-visible:[&_code]:text-accent focus-visible:[&_code]:decoration-solid focus-visible:[&_code]:decoration-current hover:[&_code]:text-accent hover:[&_code]:decoration-solid hover:[&_code]:decoration-current";

/**
 * Text past this many characters stays plain: a whole tool output can be megabytes, and every
 * path in it would be an element.
 */
export const FILE_LINK_LIMIT = 256 * 1024;
/** Nor does a text with more paths than this link any: a listing of thousands would be thousands of buttons. */
export const FILE_LINK_COUNT = 500;

export function linksFilePaths(text: string): boolean {
  return text.length <= FILE_LINK_LIMIT && splitFilePaths(text).filter((part) => typeof part !== "string").length <= FILE_LINK_COUNT;
}

export function FilePathLink({ path, code, open, children }: { path: string; code: boolean; open: (path: string) => void; children?: ReactNode }) {
  const t = useT();
  const label = children ?? (code ? <code>{path}</code> : path);
  return <button type="button" className={code ? `${MARKDOWN_FILE_CLS} ${MARKDOWN_FILE_CODE_CLS}` : MARKDOWN_FILE_CLS} title={t("Open {path}", { path })} onClick={() => open(path)}>{label}</button>;
}

export function CodeFileName({ name, open }: { name: string; open: (path: string) => void }) {
  const lookup = useContext(FileNameLookupContext);
  const [missing, setMissing] = useState(() => lookup?.known(name) === false);
  useEffect(() => {
    if (lookup === null) return;
    let live = true;
    void lookup.ask(name).then((found) => { if (live) setMissing(!found); });
    return () => { live = false; };
  }, [lookup, name]);
  return missing && lookup !== null ? <code>{name}</code> : <FilePathLink path={name} code open={open} />;
}

export function linkFilePaths(text: string, open: ((path: string) => void) | null, end = text.length): ReactNode {
  if (open === null || text.length > FILE_LINK_LIMIT) return text.slice(0, end);
  const parts = splitFilePaths(text, end);
  if (parts.length === 1 && typeof parts[0] === "string") return parts[0];
  if (parts.filter((part) => typeof part !== "string").length > FILE_LINK_COUNT) return text.slice(0, end);
  return parts.map((part, index) => typeof part === "string" ? part : <FilePathLink key={index} path={part.path} code={false} open={open} />);
}
