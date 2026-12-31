import { CLOSE, DATA, Frames } from "./core-frames.ts";

/** Where a first paint ends, and what stands before its screen: a clear for the main one, a switch for the alternate one. */
const END = "\x1b[?9001", CLEAR = "\x1b[H\x1b[2J", ALTERNATE = "\x1b[?1049h";
/** Without the escape sequences that are no colour and no style. */
const styled = (paint: string): string => paint.split("\x1b").map((part, at) =>
  at === 0 ? part : /^\[[\d;:]*m/.test(part) ? `\x1b${part}` : part.replace(/^(?:\[[0-?]*[ -/]*[@-~]|\][^\p{Cc}]*\p{Cc}?|[PX^_].*|[ -/]*[0-Z\\^-~])/su, "")).join("");

const KEYS: Record<string, number> = { enter: 13, tab: 9, esc: 27, escape: 27, space: 32, backspace: 127 };
const ARROWS: Record<string, string> = { up: "A", down: "B", right: "C", left: "D", end: "F" };
const WITH: Record<string, number> = { shift: 1, alt: 2, ctrl: 4 };

/**
 * The bytes of a key (`s`, `down`, `ctrl+u`) as a program in these modes reads it: the paint sets them as the program did.
 * Only keys that every terminal sends alike: for another one it fails, and types nothing that means something else.
 */
function bytesOf(key: string, paint: string): string {
  const [, modifiers, name] = /^((?:(?:shift|alt|ctrl)\+)*)(.+)$/su.exec(key)!, held = modifiers!.split("+").filter(Boolean);
  const mask = held.reduce((sum, one) => sum + WITH[one]!, 0), arrow = ARROWS[name!];
  if (arrow) return mask ? `\x1b[1;${mask + 1}${arrow}` : `\x1b${paint.includes("\x1b[?1h") ? "O" : "["}${arrow}`;
  const code = KEYS[name!] ?? (/^.$/su.test(name!) ? name!.codePointAt(0)! : undefined);
  // a letter with shift is a key of its own ("A")
  const shiftable = !held.includes("shift") || name! in KEYS;
  // kitty's way, where a program asks for it: the keys whose old bytes mean two things
  if (code !== undefined && shiftable && paint.split("\x1b").some((part) => /^\[=[1-9]\d*;1u/.test(part)) && (mask || code === 27)) return `\x1b[${code}${mask ? `;${mask + 1}` : ""}u`;
  if (key === "shift+tab") return "\x1b[Z";
  if (code === undefined || held.includes("shift") || (held.includes("ctrl") && !/^[a-z]$/.test(name!))) throw new Error(`No key ${key}`);
  return `${held.includes("alt") ? "\x1b" : ""}${String.fromCodePoint(held.includes("ctrl") ? code & 31 : code)}`;
}

/** Whether there are bytes for that key, as a program in these modes reads it. */
export const isKey = (key: string, paint = ""): boolean => { try { return bytesOf(key, paint) !== ""; } catch { return false; } };

/**
 * Looks at a terminal, and types into it where `write` is given. herdr-core's own calls do not serve here: `terminal.read`
 * leaves the colours out, and `terminal.keys` holds a key until nobody has typed for 3 s and presses it on whatever is
 * there by then. An attached viewer gets a paint of the whole screen first, and what it types goes in at once.
 * It has the terminal's own size, as one that types sets it. Resolved once herdr-core has taken what was typed.
 */
export async function attach(
  socket: string, { address: terminal, cols, rows }: { address: string; cols: number; rows: number },
  write?: (keys: (key: string) => string) => string, ms = 10_000,
): Promise<{ screen: string; alternate: boolean; has: (key: string) => boolean }> {
  const frames = new Frames(socket, ms);
  const painted = Promise.withResolvers<string>(), left = Promise.withResolvers<void>(), failed = Promise.withResolvers<never>();
  const fail = (why: string): void => failed.reject(new Error(`terminal.attach: ${why}`));
  failed.promise.catch(() => {});
  const timer = setTimeout(() => fail(`no answer in ${ms} ms`), ms);
  void frames.ended.then(() => fail("closed without an answer"));
  const decoder = new TextDecoder();
  let paint = "";
  try {
    const channel = await frames.attach({ terminal, cols, rows, observe: !write }, (kind, payload, from) => {
      if (kind === CLOSE) {
        left.resolve();
        fail("the terminal ended");
      }
      if (kind !== DATA) return;
      from.credit(payload.length);
      paint += decoder.decode(payload, { stream: true });
      const end = paint.indexOf(END);
      if (end >= 0) painted.resolve(paint.slice(0, end));
    });
    const all = await Promise.race([painted.promise, failed.promise]);
    const alternate = all.includes(ALTERNATE), shown = all.split(alternate ? ALTERNATE : CLEAR).at(-1)!;
    if (write) channel.send(DATA, write((key) => bytesOf(key, shown)));
    channel.send(CLOSE);
    await Promise.race([left.promise, failed.promise]);
    return { screen: styled(shown).replaceAll("\r\n", "\n"), alternate, has: (key) => isKey(key, shown) };
  } finally {
    clearTimeout(timer);
    frames.end();
  }
}
