/**
 * Takes the secrets out of words that others may see: an alert lies on a locked phone, and stays in its list of alerts.
 *
 * Adapted from GOAT 2 (`goat-si/goat`, MIT), packages/secret-redaction: what is a secret is said by the rules in
 * secret-rules.ts alone, all of which look at the same text; what they find is joined and taken out in one go. Of that
 * package this has what reads text. Its cases (secrets.fixture.json) hold here as they do there.
 */
import { MARK, RULES, SECRET_NAME } from "./secret-rules.ts";

/** What stands for a secret. It says so in any language. */
export const HIDDEN = "•••";

interface Shared { id: string; pattern: string; flags: string; keep: number[]; notFollowedBy?: string }
interface Pattern extends Shared { kind: "regex"; redactGroup?: number; separator: string; followedBy?: string }
/** Its name says whether what stands behind that is a secret. */
interface Named extends Shared { kind: "named"; nameGroup: number; wrap: string; decodeName?: "percent-ascii" | "json-ascii" }
/** The number of a card, whose last digit has to agree with the others. */
interface Card extends Shared { kind: "luhn"; digitsGroup: number; minDigits: number; maxDigits: number; issuerPrefix: string }
export type Rule = Pattern | Named | Card;
interface Compiled<R extends Rule = Rule> { rule: R; order: number; all: RegExp; /** The same at one place alone; null where the rule needs the start of a line or more than a word. */ here: RegExp | null; not: RegExp | null; followed: RegExp | null; issuer: RegExp | null }
interface Range { start: number; end: number }
/** `around`: what stands before and after the sign for it, for a value that needs its quotes. */
interface Span extends Range { order: number; around?: readonly [string, string] | undefined }

const IS_SECRET = new RegExp(SECRET_NAME.pattern, SECRET_NAME.flags);
const KEYS = new Set(["pem-private-key-block", "pem-private-key-header"]);
/** They go by what stands around a value, and so look at the whole text, not only at what is between two private keys. */
const isStructural = ({ id }: Rule): boolean => /^(?:header-line|json-secret-pair|query-secret-param|cli-secret-flag|url-userinfo|secret-assignment.*)$/.test(id);
/** `max_tokens` and the like count what a model reads and writes, which GOAT 2 takes for a secret: agents work with such numbers all day. */
const COUNTS = /tokens$/i, COUNT = /^-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;
/** One that was taken out before is no secret, also as it stands in an address. */
const isTakenOut = (id: string, value: string): boolean => value === MARK ? /^(?:url-userinfo|query-secret-param|secret-assignment.*)$/.test(id) : (id === "query-secret-param" || id === "secret-assignment") && value.toUpperCase() === "%5BREDACTED%5D";

const COMPILED: readonly Compiled[] = RULES.map((rule, order) => ({
  rule, order, all: new RegExp(rule.pattern, `g${rule.flags}`), here: KEYS.has(rule.id) || rule.id === "header-line" ? null : new RegExp(rule.pattern, `y${rule.flags}`),
  not: rule.notFollowedBy ? new RegExp(`(?:${rule.notFollowedBy})`, "y") : null, followed: rule.kind === "regex" && rule.followedBy ? new RegExp(`(?:${rule.followedBy})`, "y") : null,
  issuer: rule.kind === "luhn" ? new RegExp(rule.issuerPrefix) : null,
}));
const isCard = (one: Compiled): one is Compiled<Card> => one.rule.kind === "luhn";
const matchesAt = (pattern: RegExp, text: string, at: number): boolean => { pattern.lastIndex = at; return pattern.test(text); };

const ESCAPES: Readonly<Record<string, string>> = { '"': '"', "\\": "\\", "/": "/", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" };
/** A name as it is meant: what is no ASCII stays, or becomes a sign that no rule knows. */
function decoded(name: string, how: Named["decodeName"]): string {
  if (how === "percent-ascii") return name.replace(/%([0-7][0-9A-Fa-f])/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
  return how !== "json-ascii" ? name : name.replace(/\\(?:u([0-9A-Fa-f]{4})|(["\\/bfnrt]))/g, (all, hex: string | undefined, simple: string | undefined) => {
    if (hex === undefined) return ESCAPES[simple!] ?? all;
    const code = parseInt(hex, 16);
    return code < 0x80 ? String.fromCharCode(code) : "�";
  });
}

/** What agrees with its last digit, as the numbers of all cards do. */
function agrees(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    const digit = Number(digits[digits.length - 1 - i]), twice = digit * 2;
    sum += i % 2 === 0 ? digit : twice > 9 ? twice - 9 : twice;
  }
  return sum % 10 === 0;
}
/** Ids that a program made may hold such a number by chance: a UUID, `goat-` with eight signs, and a word with 32. */
function isInId(text: string, start: number, end: number): boolean {
  const stands = (from: number, to: number): boolean => !/[A-Za-z0-9_-]/.test(text.charAt(from - 1)) && !/[A-Za-z0-9_-]/.test(text.charAt(to));
  for (let at = Math.max(0, end - 36); at <= start; at++) for (const length of [36, 13]) {
    if (at + length >= end && at + length <= text.length && stands(at, at + length) && /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|goat[-/][0-9a-f]{8})$/.test(text.slice(at, at + length))) return true;
  }
  for (let line = Math.max(0, end - 33); line <= start; line++) {
    if (line + 33 < end || !/^_[0-9a-f]{32}$/.test(text.slice(line, line + 33))) continue;
    let at = line;
    while (/[a-z]/.test(text.charAt(at - 1))) at--;
    if (at < line && stands(at, line + 33)) return true;
  }
  return false;
}
/** So may the digest of a file or a commit: it is just so long, in one case, and has a letter that no card system pads with. `isStart`, `isEnd`: the text itself ends there, and not only this part of it. */
function isInDigest(text: string, start: number, end: number, isStart: boolean, isEnd: boolean): boolean {
  let from = start, to = end;
  while (from > 0 && end - from <= 128 && /[A-Za-z0-9]/.test(text.charAt(from - 1))) from--;
  while (to < text.length && to - from <= 128 && /[A-Za-z0-9]/.test(text.charAt(to))) to++;
  if ((from === 0 && !isStart) || (to === text.length && !isEnd) || text.charAt(from - 1) === "]") return false;
  const run = text.slice(from, to);
  return [40, 64, 96, 128].includes(run.length) && (/^(?=.*[abce])[0-9a-f]+$/.test(run) || /^(?=.*[ABCE])[0-9A-F]+$/.test(run));
}
/** Where the card of this match stands, if it is one. */
function cardIn({ rule, not, issuer }: Compiled<Card>, match: RegExpExecArray, text: string, before: number): Range & { is: boolean } {
  const shown = match[rule.digitsGroup]!, start = before + match.index + match[0].length - shown.length, end = start + shown.length, digits = shown.replace(/[^0-9]/g, "");
  return { start, end, is: !(not && matchesAt(not, text, end)) && !isInId(text, start, end) && digits.length >= rule.minDigits && digits.length <= rule.maxDigits && issuer!.test(digits) && agrees(digits) };
}
/** All cards of `part`, which begins at `at` in the text of `whole` signs. */
function cards(part: string, at: number, one: Compiled<Card>, whole: number, found: Span[]): void {
  // that rule looks at the start of what is left each time
  const isPrefixed = one.rule.id === "card-number-alphanumeric-prefix";
  for (let from = 0; from < part.length;) {
    one.all.lastIndex = isPrefixed ? 0 : from;
    const match = one.all.exec(isPrefixed ? part.slice(from) : part);
    if (!match) return;
    const { start, end, is } = cardIn(one, match, part, isPrefixed ? from : 0);
    if (is && !isInDigest(part, start, end, at === 0, at + part.length === whole)) found.push({ start: at + start, end: at + end, order: one.order });
    // a number may begin within another one
    if (!isPrefixed) { from = start + 1; continue; }
    from = end;
    while (/[0-9]/.test(part.charAt(from)) || (part[from] === "-" && /[0-9]/.test(part.charAt(from + 1)))) from++;
  }
}

/** The secret in this match of `part`, which begins at `at`; null where the rule does not mean it. */
function secretIn({ rule, order, not, followed }: Compiled<Pattern | Named>, match: RegExpExecArray, part: string, at: number): Span | null {
  const after = match.index + match[0].length;
  if ((not && matchesAt(not, part, after)) || (followed && !matchesAt(followed, part, after))) return null;
  const name = rule.kind === "named" ? decoded(match[rule.nameGroup] ?? "", rule.decodeName) : null;
  if (name !== null && !IS_SECRET.test(name)) return null;
  const start = rule.keep.reduce((sum, group) => sum + (match[group]?.length ?? 0), match.index), only = rule.kind === "regex" && rule.redactGroup !== undefined ? match[rule.redactGroup] : undefined;
  if (rule.kind === "regex" && rule.redactGroup !== undefined && only === undefined) return null;
  const end = only === undefined ? after : start + only.length;
  if (isTakenOut(rule.id, part.slice(start, end)) || (name !== null && COUNTS.test(name) && COUNT.test(part.slice(start, end)))) return null;
  const [before, behind] = rule.kind === "named" ? [rule.wrap, rule.wrap] : [rule.separator, ""];
  return { start: at + start, end: at + end, order, around: before || behind ? [before, behind] : undefined };
}
const isWithin = (ranges: readonly Range[], { start, end }: Range): boolean => ranges.some((range) => range.start <= start && end <= range.end);
function secrets(part: string, at: number, one: Compiled<Pattern | Named>, found: Span[], keys: readonly Range[] = []): void {
  one.all.lastIndex = 0;
  for (let match; (match = one.all.exec(part)) !== null;) {
    const span = secretIn(one, match, part, at);
    if (span) {
      // what ends one address may begin the next
      if (one.rule.kind === "regex" && one.rule.redactGroup !== undefined && span.end - at > match.index && span.end - at < one.all.lastIndex) one.all.lastIndex = span.end - at;
      if (!isWithin(keys, span)) found.push(span);
    }
    if (match[0].length === 0) one.all.lastIndex++;
  }
}
/** The one that begins just here, where something before it was taken out. */
function first(part: string, at: number, one: Compiled, found: Span[]): void {
  if (!one.here) return;
  one.here.lastIndex = 0;
  const match = one.here.exec(part);
  if (!match) return;
  if (isCard(one)) { const { start, end, is } = cardIn(one, match, part, 0); if (is) found.push({ start: at + start, end: at + end, order: one.order }); return; }
  const span = secretIn(one as Compiled<Pattern | Named>, match, part, at);
  if (span) found.push(span);
}

/** As few as there can be: those that lie over each other are one. Two that touch stay two. */
function joined(spans: Span[]): Span[] {
  const all: Span[] = [];
  for (const span of [...spans].sort((a, b) => a.start - b.start || a.order - b.order || b.end - a.end)) {
    const last = all.at(-1);
    if (last && span.start < last.end) last.end = Math.max(last.end, span.end);
    else all.push({ ...span });
  }
  return all;
}
/** The text with `spans` taken out. `news`: where the signs for them stand now, `marks`: those from before too. */
function without(text: string, spans: readonly Span[], before: readonly Range[]): { text: string; news: Range[]; marks: Range[] } {
  const parts: string[] = [], news: Range[] = [], marks: Range[] = [];
  let from = 0, length = 0, next = 0;
  const carry = (until: number): void => { for (; next < before.length && before[next]!.end <= until; next++) marks.push({ start: length + before[next]!.start - from, end: length + before[next]!.end - from }); };
  for (const { start, end, around: [open, close] = ["", ""] } of spans) {
    carry(start);
    const mark = `${open}${MARK}${close}`, at = length + start - from;
    parts.push(text.slice(from, start), mark);
    length = at + mark.length;
    const range = { start: at, end: length };
    news.push(range); marks.push(range);
    from = end;
  }
  carry(Infinity);
  return { text: [...parts, text.slice(from)].join(""), news, marks };
}

/** So often it is looked at what stands right behind a sign: two secrets may touch, and three. */
const ROUNDS = 4;
/** The text with a mark for each secret in it. */
export function redacted(text: string): string {
  if (text === "") return text;
  const keys: Span[] = [];
  for (const one of COMPILED) if (KEYS.has(one.rule.id)) secrets(text, 0, one as Compiled<Pattern>, keys);
  const blocks = joined(keys).filter(({ start, end }) => start < end), parts: Range[] = [];
  let from = 0;
  for (const { start, end } of blocks) { if (from < start) parts.push({ start: from, end: start }); from = Math.max(from, end); }
  if (from < text.length) parts.push({ start: from, end: text.length });
  const found: Span[] = [...blocks];
  for (const one of COMPILED) {
    if (KEYS.has(one.rule.id)) continue;
    if (isStructural(one.rule)) secrets(text, 0, one as Compiled<Pattern | Named>, found, blocks);
    for (const { start, end } of parts) {
      const part = text.slice(start, end);
      if (isCard(one)) cards(part, start, one, text.length, found);
      else if (!isStructural(one.rule)) secrets(part, start, one as Compiled<Pattern | Named>, found);
      // behind a private key a line begins anew for those that go by a word, though the text goes on
      else if (start > 0 && !/^(?:header-line|json-secret-pair|query-secret-param)$/.test(one.rule.id)) first(part, start, one, found);
    }
  }
  const spans = joined(found);
  if (spans.length === 0) return text;
  let now = without(text, spans, []);
  for (let round = 0; round < ROUNDS; round++) {
    const more: Span[] = [];
    for (const { end } of now.news) {
      const until = now.marks.find((mark) => mark.start >= end)?.start ?? now.text.length;
      if (end < until && /[A-Za-z0-9_-]/.test(now.text.charAt(end))) for (const one of COMPILED) first(now.text.slice(end, until), end, one, more);
    }
    if (more.length === 0) break;
    now = without(now.text, joined(more), now.marks);
  }
  return now.text;
}

/** Of a long text so much is read, and so much where nothing in that ends a line behind what is shown. */
const READS = [4_000, 32_000] as const;
/** The beginning of a text, only as far as a key whose end is not in that. */
function begun(text: string, read: number): string {
  const part = text.slice(0, read), key = part.lastIndexOf("-----BEGIN ");
  return key < 0 || /-----END [^-]*-----/.test(part.slice(key)) ? part : part.slice(0, key) + MARK;
}
/**
 * The same for a person to read. What had such a mark already was a secret somewhere else. `shown`: no more than so many signs
 * of it are shown, so the rest of a long one is not read. What is shown is of lines that were read whole, as half a secret is
 * none that the rules know: a line without an end is left out.
 */
export function concealed(text: string, shown = Infinity): string {
  const told = (part: string): string => redacted(part).replaceAll(MARK, HIDDEN);
  let most = "";
  for (const read of READS) {
    if (shown === Infinity || text.length <= read) return told(text);
    most = told(begun(text, read));
    if (most.indexOf("\n", shown) >= 0) return most;
  }
  return `${most.slice(0, most.lastIndexOf("\n") + 1)}…`;
}
