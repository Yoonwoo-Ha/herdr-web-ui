import { fileUriPath } from "./fileUri.ts";
import type { InlineNode } from "./markdown.ts";

export function safeMarkdownHref(href: string): string | null {
  const value = href.trim();
  return /^(?:https?:\/\/|mailto:)/i.test(value) ? value : null;
}

export function webLikeHref(target: string): string | null {
  const value = target.trim();
  if (/^(?:localhost(?::\d+)?|\d{1,3}(?:\.\d{1,3}){3}:\d+|\d{1,3}(?:\.\d{1,3}){3}(?=\/))(?:\/\S*)?$/i.test(value)) return `http://${value}`;
  const match = /^([a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,})(?::\d+)?(\/\S*)?$/i.exec(value);
  if (match === null) return null;
  const [, host, path] = match;
  return /^www\./i.test(host!) || path !== undefined ? `https://${value}` : null;
}

function sandboxPath(uri: string): string | null {
  const raw = uri.slice("sandbox:".length);
  if (!raw.startsWith("/mnt/data/") || /%2f/i.test(raw)) return null;
  try {
    const path = decodeURIComponent(raw);
    if (/[\p{Cc}\\?#:]|%[\da-f]{2}|\s$/iu.test(path)) return null;
    return path.slice(1).split("/").some((part) => part === "" || part === "." || part === "..") ? null : path;
  } catch {
    return null;
  }
}

/**
 * A path that begins with two separators (`//nas/work/a.md`, a network share on a Windows PC) stays a
 * link: whether it opens is the server's to say, which knows its system and where its panes work
 * (apps/host/platform/windows-share.ts).
 */
export function markdownFileTarget(href: string): string | null {
  const value = href.trim();
  if (/^sandbox:/i.test(value)) return sandboxPath(value);
  if (/^file:\/\/\//i.test(value)) return fileUriPath(value);
  if (value === "" || value.startsWith("#")) return null;
  const target = value.replace(/#(?!L\d+(?:-L?\d+)?$).*$/, "");
  const path = target.replace(/(?::\d+){1,2}$|#L\d+(?:-L?\d+)?$/, "");
  // `C:\work\a.md` and `C:/work/a.md` are a Windows PC's paths, not a scheme named `c`
  if (path === "" || (/^[a-z][a-z0-9+.-]*:/i.test(path) && !/^[a-z]:[\\/]/i.test(path)) || (path !== target && !/[./]/.test(path))) return null;
  let decoded = path;
  try { decoded = decodeURIComponent(path); } catch {}
  // a control character belongs to no path, an encoded `%3A12` or `%23L12` names the file, not a
  // line, and an encoded space at either end would be trimmed away by the viewer
  if (/[\u0000-\u001f\u007f]|(?::\d+){1,2}$|#L\d+(?:-L?\d+)?$|^\s|\s$/.test(decoded)) decoded = path;
  return decoded + target.slice(path.length);
}

export function markdownFileNode(href: string, children: InlineNode[]): InlineNode | null {
  const path = markdownFileTarget(href);
  if (path === null) return null;
  const written = href.trim();
  if (/^sandbox:/i.test(written)) return { type: "file", path, written, children };
  return /^file:/i.test(written) || !/%[0-9a-f]{2}/i.test(written) || path === written
    ? { type: "file", path, children } : { type: "file", path, written, children };
}
