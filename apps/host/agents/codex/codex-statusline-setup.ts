import { randomUUID } from "node:crypto";
import { closeSync, constants, fchmodSync, fchownSync, fstatSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readSync, unlinkSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { exchangeFiles } from "../../platform/exchange-files.ts";
import { privateStateRefusal } from "../../platform/private-state.ts";

const MAX_BYTES = 256 * 1024;
const DEFAULT_ITEMS = ["model-with-reasoning", "current-dir", "thread-name"];

function appendItem(text: string): string | null {
  const key = /^[ \t]*(?:tui[ \t]*\.[ \t]*)?status_line[ \t]*=[ \t]*\[/m.exec(text);
  if (!key) return null;
  const token = /#[^\n]*|"(?:[^"\\\r\n]|\\.)*"|'[^'\r\n]*'|\]/g;
  token.lastIndex = key.index + key[0].length;
  let last: RegExpExecArray | undefined;
  for (let match; (match = token.exec(text));) {
    if (match[0].startsWith("#")) continue;
    if (match[0] !== "]") { last = match; continue; }
    if (!last) return null;
    const end = last.index + last[0].length;
    const rest = text.slice(end, match.index);
    const newline = rest.match(/\r?\n/)?.[0];
    if (!newline) return text.slice(0, end) + ', "thread-id"' + text.slice(end);
    const indent = text.slice(text.lastIndexOf("\n", last.index) + 1, last.index).match(/^[ \t]*/)![0];
    const nextRow = rest.lastIndexOf("\n") + 1;
    const comma = /^[ \t]*,/.test(rest) ? "" : ",";
    return text.slice(0, end) + comma + rest.slice(0, nextRow) + indent + '"thread-id",' + newline + text.slice(end + nextRow);
  }
  return null;
}

function withThreadId(text: string): string | null {
  const bom = text.startsWith("\uFEFF") ? "\uFEFF" : "";
  const body = text.slice(bom.length);
  const config = Bun.TOML.parse(body) as { tui?: Record<string, unknown> };
  const tui = config.tui ?? {};
  if (typeof tui !== "object" || Array.isArray(tui) || "status_line_provider" in tui) return null;
  const items = tui.status_line ?? DEFAULT_ITEMS;
  if (!Array.isArray(items) || !items.length || items.includes("thread-id") || !items.every(item => typeof item === "string")) return null;
  const status = [...items, "thread-id"];
  let next: string | null;
  if ("status_line" in tui) next = appendItem(body);
  else {
    const newline = body.includes("\r\n") ? "\r\n" : "\n";
    const line = 'status_line = ["' + status.join('", "') + '"]';
    const header = /^[ \t]*\[\s*tui\s*\][ \t]*(?:#[^\r\n]*)?/m;
    if (config.tui === undefined) next = body + (body && !body.endsWith("\n") ? newline : "") + "[tui]" + newline + line + newline;
    else if (header.test(body)) next = body.replace(header, "$&" + newline + line);
    else next = "tui." + line + newline + body;
  }
  const expected = { ...config, tui: { ...tui, status_line: status } };
  return next && Bun.deepEquals(Bun.TOML.parse(next), expected, true) ? bom + next : null;
}

function readConfig(path: string) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const file = fstatSync(fd, { bigint: true });
    if (!file.isFile() || file.nlink !== 1n || !(file.mode & 0o200n) || file.size > MAX_BYTES) return null;
    const bytes = Buffer.alloc(Number(file.size) + 1);
    const count = readSync(fd, bytes);
    if (count !== Number(file.size)) return null;
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, count));
    return { text, dev: file.dev, ino: file.ino, changed: file.ctimeNs, mode: Number(file.mode & 0o777n), uid: Number(file.uid), gid: Number(file.gid) };
  } finally { closeSync(fd); }
}

/** One decision per Codex home. A later /statusline edit belongs to the user. */
export function ensureCodexThreadIdOnce(home: string): void {
  if (!isAbsolute(home)) return;
  try {
    const path = join(home, "config.toml");
    const marker = join(home, ".ovis-thread-id-v1");
    if (lstatSync(marker, { throwIfNoEntry: false })) return;
    if (!lstatSync(home, { throwIfNoEntry: false })) mkdirSync(home, { mode: 0o700 });
    const folder = lstatSync(home);
    if (!folder.isDirectory() || folder.uid !== process.getuid?.() || !(folder.mode & 0o200)) return;
    const exists = lstatSync(path, { throwIfNoEntry: false });
    if (exists && !exists.isFile()) return;
    if (privateStateRefusal(path, process.platform, process.getuid?.(), false)) return;
    const before = exists ? readConfig(path) : undefined;
    if (before === null) return;
    const next = withThreadId(before?.text ?? "");
    const claim = () => writeFileSync(marker, "", { flag: "wx", mode: 0o600 });
    if (!next) { claim(); return; }
    if (Buffer.byteLength(next) > MAX_BYTES) return;

    const temp = join(home, `.ovis-config-${randomUUID()}.bak`);
    let cleanup = true;
    const fd = openSync(temp, "wx", 0o600);
    try {
      try {
        writeFileSync(fd, next);
        if (before) {
          const created = fstatSync(fd);
          if (created.uid !== before.uid || created.gid !== before.gid) fchownSync(fd, before.uid, before.gid);
          fchmodSync(fd, before.mode);
        }
        fsyncSync(fd);
      } finally { closeSync(fd); }
      claim();
      try {
        if (!before) linkSync(temp, path);
        else if (Bun.deepEquals(readConfig(path), before, true)) {
          exchangeFiles(temp, path);
          cleanup = false;
        }
      } catch {
        unlinkSync(marker);
      }
      if (!cleanup && before) {
        // Exchange changes ctime. Keep the displaced file if its identity or contents changed during publication.
        const displaced = readConfig(temp);
        cleanup = displaced !== null && Bun.deepEquals({ ...displaced, changed: before.changed }, before, true);
      }
    } finally {
      if (cleanup) try { unlinkSync(temp); } catch {}
    }
  } catch {}
}
