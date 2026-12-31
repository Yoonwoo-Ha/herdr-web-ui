import { ENDS, NAMES } from "../kind-names.ts";

/**
 * The letters, numbers and marks that ASCII does not have all stand as this one in what these patterns look at. Each of them
 * would have all of Unicode in it many times over, and to make them ready took a phone with Chrome a quarter of a second,
 * while a chat was opened or somebody scrolled.
 */
const OTHER = "ª", plain = (text: string): string => text.replace(/[\u0080-\uffff]+/g, (some) => some.replace(/[\p{L}\p{N}\p{M}]+/gu, ({ length }) => OTHER.repeat(length)));
const LETTER = `A-Za-z\\d${OTHER}_`, ROOT = "(?:~\\/|[A-Za-z]:\\/|\\.{1,2}\\/|\\/)", END = "\\.[A-Za-z\\d]{1,8}", LINE = "(?::\\d+(?:[:-]\\d+)?|#L\\d+(?:-L?\\d+)?)?";
const ROOTED = new RegExp(`^${ROOT}`);
/** What the address of a page has in this place stands in a name between signs, `[locale]` or `$id`, and a folder that no address tells in `(auth)`. */
const FILLED = `(?:\\[{1,2}[${LETTER}.=-]+\\]{1,2}|\\$(?=[${LETTER}]))`, UNTOLD = `\\([${LETTER}.-]+\\)`;
const SIGNS = `[${LETTER}@.+-]*(?:${FILLED}[${LETTER}@.+-]*)*`, SOME = `(?=[${LETTER}@.+$\\[-])`;
const PART = `(?:${UNTOLD}|${SOME})${SIGNS}`, FIRST = `(?:${UNTOLD}|\\.?(?!\\.)${SOME})`, NAME = `(?:${FIRST}${SIGNS}${END}|(?:${NAMES})(?![-.]?\\w))`;
/** What a file is known by without a folder, also where it stands in a sentence. `.js`, `.rs` and `.sh` are not among them: `Node.js`, `docs.rs`. */
const PLAIN = "\\.(?:mdx?|[cm]?tsx?|jsx|[cm]js|jsonc?|jsonl|pyi?|ipynb|css|s[ac]ss|less|html?|ya?ml|toml|svg|png|jpe?g|gif|webp|avif|heic|pdf|csv|tsv|xlsx?|docx?|pptx?|txt|sql|vue|svelte|swift|kts?|java|rb|php|[ch]pp)";
/** Names that most folders have. */
const COMMON = "index|main|mod|lib|page|layout|route|package(?:-lock)?|[jt]sconfig|[Cc]argo|README|LICENSE|CHANGELOG|CONTRIBUTING|CLAUDE|AGENTS|SKILL|config|settings|types|utils|styles?|setup|schema|test|build|pom|(?:docker-)?compose|pyproject|requirements|conftest|__\\w+__";
/**
 * It begins where a run of its letters does: from each of them a line of `+` would be tried anew. And not behind what a
 * program or a pattern has filled in, `${DIR}/a.ts`: the rest alone is another file.
 */
const BARE = new RegExp(`(?:^|[^${LETTER}/.@~+$)\\[\\]}*%\\\\?-]|\\[(?!\\[)|\\+(?=~))((?:(?:(?![$+-])${ROOT}?(?:${PART}\\/)+|~\\/|[A-Za-z]:\\/|@)${NAME}|(?:[${LETTER}][${LETTER}.+-]*(?:${PLAIN})|(?:${COMMON})${END})(?!\\.?\\w))${LINE})(?![\\w/])`, "g");
// in code its end is known, so it may have blanks: behind its first folder, or `run a.ts` would be one
const WORDS = `${PART}(?: ${PART})*`, LAST = `(?:${FIRST}${SIGNS}(?: ${SOME}${SIGNS})*${END}|${NAMES})`, ALONE = `(?:(?=[${LETTER}+-])|\\[{1,2}[${LETTER}.-]+\\]{1,2}(?=\\.))[${LETTER}@.+-]*${END}|${NAMES}`;
const CODE = new RegExp(`^(?!\\$)(?:${ROOT}(?:${WORDS}\\/)*${LAST}|${PART}\\/(?:${WORDS}\\/)*${LAST}|${ALONE})${LINE}$`), WINDOWS = new RegExp(`^(?:[a-z]:|\\.{1,2}|${PART})\\\\(?:${PART}[\\\\/])*${NAME}${LINE}$`, "i");
/** Longer than any path: it would only take time. */
const LONG = 4_096;
/** The line in a file, at the end of its path. */
const AT = /(?::\d+)+(?:-\d+)?$|#L[\d-L]+$/;

/** Names of code that look like files. One by one: `tool.ts`, `os.py` and `Math.js` are files. */
const NONE = /^(?:(?:Node|Next|Nuxt|Vue|Three|Express)\.js|process\.(?:env|argv|cwd|exit|platform|std(?:out|err|in))(?:\.\w+)?|Math\.(?:random|floor|ceil|round|max|min|abs|pow|sqrt|trunc|sign|log)|JSON\.(?:parse|stringify)|console\.(?:log|error|warn|info|debug)|Object\.(?:keys|values|entries|assign|freeze)|Array\.(?:from|isArray)|Promise\.(?:all|race|any|allSettled|resolve|reject)|Number\.(?:isFinite|isInteger|parseInt|parseFloat)|tool\.(?:monitor|read|bash|grep|write|edit)|os\.(?:path|environ|getcwd|getenv)|sys\.(?:argv|path|exit|stdout|stderr)|window\.(?:location|history|open)|document\.(?:body|title|cookie))$/;
/** What a program calls on something of its own: `res.json`, `self.db`, `np.log`. */
const CALLED = /^(?:(?:self|this|cls)\.[\w.]+|(?:\w+\.)*(?:res|resp|response|req|request|r|self|this|cls|ctx|np|numpy|pd|df|torch|tf|math|mock|threading|asyncio|itertools|axios|router|logger|moment|std|stream|obj|mutex|iterator|effect|x|_))\.(?:json|log|diff|patch|lock|zip|sql|db|html|fig|conf|c|h|ex|exe|iso|dat|ods|doc|csv|pdf)$/i;
/** A command that has the path of its program: with an option, out of a folder of programs, or `./run a.ts`. */
const COMMAND = / --?[a-z]|(?:^|\/)\.?s?bin\/[^/ ]+ |^\.{1,2}\/[^ ]+ /i;
/** The ends of the names of sites that a file is not taken for one by. */
const SITES = "(?:com|org|net|io|dev|ai|co|sh|rs|app(?!\\/Contents\\/)|page|site|cloud|xyz|gg|me|so|edu|gov|eu|uk|de|fr|kr|jp|cn)";
/** What a program at home serves, by its port or its number, and a site that is named with `www.` or has more behind its name. */
const HOME = /^(?:localhost|\d{1,3}(?:\.\d{1,3}){3}(?=[:/]))(?::\d+)?(?:[/?#]|$)/i, SITE = new RegExp(`^(?:www\\.[^\\s/:?#]+\\.[^\\s/:?#.]+(?::\\d+)?(?:[/?#]|$)|(?:[a-z\\d-]+\\.)+${SITES}(?::\\d+)?\\/)`, "i");
/** Where a link leads whose target is a page without `https://`, as people and agents write one: `www.a.dev`, `a.dev/guide`, `localhost:3000`. All else stays as it is: `a.dev` may as well be a file. */
export const pageIn = (target: string): string => HOME.test(target) ? `http://${target}` : SITE.test(target) ? `https://${target}` : target;
/** `example.com/a.html` is a page, and `/api/users.json` one that a program asks for. On a Mac a program is a folder, `Ovis.app`. */
const PAGE = new RegExp(`^(?:localhost|\\d+(?:\\.\\d+){3}|(?:[a-z\\d-]+\\.)+${SITES}|\\/(?:api|v\\d+))\\/`, "i");
/** `vercel/next.js` is a project, and in `TypeScript/Node.js` stand two. */
const PROJECT = /^(?!(?:src|libs?|js|dist|build|public|static|assets|scripts|vendor)\/)[^/]+\/(?:node|next|nuxt|vue|react|three|express|ember|backbone|alpine|d3|p5)\.js$|^([a-z]+)js\/\1\.js$/i;

const lastOf = (path: string): string => path.replace(AT, "").split(/[\\/]/).at(-1)!, ONE = new RegExp(`^(?:${NAMES})$`);
/** `1.0/2.5` is none. */
const hasWord = (path: string): boolean => ONE.test(lastOf(path)) || /\p{L}/u.test(path.replace(AT, "").replace(/\.[A-Za-z\d]{1,8}$/, ""));
function endsAsFile(name: string): boolean {
  const at = name.lastIndexOf("."), before = name.slice(0, at), end = name.slice(at + 1);
  if (at < 1 || !ENDS.has(end.toLowerCase())) return false;
  // `SCAN_1.PDF`, but neither `ContentType.JSON` nor `threading.Lock`
  return !/[A-Z]/.test(end) || (end === end.toUpperCase() && (!/[a-z]/.test(before) || /[\d_-]/.test(before)));
}
/** Whether it is surely a file, by its end or by a line behind it, and may be shown by its name alone. */
export const isSure = (path: string): boolean => !/\s/.test(path) && (AT.test(path) || ONE.test(lastOf(path)) || endsAsFile(lastOf(path)));
/** A word between lines, of which the first may be read already; what of a path follows; and that it stands in a folder. */
const LINED = /^__?\w{1,40}?__(?!\w)/, AHEAD = /^__?\w{1,40}?__(?:[\\/]__\w{1,40}?__)*[\\/](?!_)/, BELOW = /[^\s_][\\/](?:__\w{1,40}?__[\\/])*_?$/;
/**
 * Whether the lines with which this `text` goes on belong to a name in a path, as in `src/__tests__/a.ts`, `src/__tests__` and
 * `pkg/__init__.py`, and make no strong word. `__Yes__/__No__` are two of these. `before`: what stands before it.
 */
export const isLined = (before: string, text: string): boolean => LINED.test(text) && (AHEAD.test(text) || isSure(/^[\w./\\@~+-]{1,300}/.exec(text)![0].replace(/\.+$/, "")) || BELOW.test(before.slice(-300)));
/** What has the look of a path and is something else, as `Vue.js/React.js/Node.js`. */
const isElse = (path: string): boolean => NONE.test(path) || CALLED.test(path) || PAGE.test(path) || PROJECT.test(path) || (/[^\\/][\\/]/.test(path) && !ROOTED.test(path) && path.split(/[\\/]/).every(endsAsFile));

const FAR = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u, LATIN = /[A-Za-z]/;
/** A word of Korean, Japanese or Chinese may stand right at a path: `docs/a.md를`. */
function* runs(text: string): Generator<string> {
  if (!FAR.test(text)) return yield text;
  let start = 0, at = 0, before = "";
  for (const sign of text) {
    if ((LATIN.test(sign) && FAR.test(before)) || (LATIN.test(before) && FAR.test(sign))) { yield text.slice(start, at); start = at; }
    before = sign;
    at += sign.length;
  }
  yield text.slice(start);
}

/** Whether something goes on with these words, that the text before it began: `<name>/src/a.ts`, `"src"/a.ts`. What is asked of a server is no file either: `GET /users/all.json`. */
const isRest = (text: string, at: number): boolean => text[at] === "/" && /(?:[\p{L})\]}_-][>"'`”’]|\b(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS) )$/u.test(text.slice(Math.max(0, at - 9), at));
/** `a/b.length` is none, and a sentence goes on without a blank in `him/her.Then`; what lies so deep is one of a kind that nobody knows here. */
const DEEP = /^[^/]*\/.*\/[^/]*\.[a-z][a-z\d]+$/;

/**
 * The files that a text names, with a folder and an end or as a person names one to an agent, `@a.ts`, and the words
 * between them. `goesOn`: what stands right before it belongs to its first word.
 */
export function pathsIn(text: string, goesOn = false): (string | { path: string })[] {
  // most texts name none, and there are many of them
  if (!/[/@]|[\p{L}\p{N}]\.[A-Za-z]/u.test(text)) return [text];
  const parts: (string | { path: string })[] = [];
  let start = 0, from = 0;
  for (const run of runs(text)) {
    if (/[./@]/.test(run)) for (const { index, 0: all, 1: found = "" } of plain(run).matchAll(BARE)) {
      const at = start + index + all.length - found.length, path = text.slice(at, at + found.length);
      if ((goesOn && at === 0) || isRest(text, at) || (text[at - 1] === ":" && /^\d+\//.test(path))) continue;
      if (!hasWord(path) || isElse(path) || !(ROOTED.test(path) || isSure(path) || DEEP.test(path))) continue;
      if (at > from) parts.push(text.slice(from, at));
      parts.push({ path });
      from = at + path.length;
    }
    start += run.length;
  }
  if (from < text.length) parts.push(text.slice(from));
  return parts;
}

/** Whether a piece of code is a folder: `apps/web/client/`, `~/shots/`. One that begins with a slash may as well be the address of a page, and `s/a/b/` puts one word in the place of another. */
export const isFolder = (code: string): boolean => code.length < LONG && FOLDER.test(plain(code)) && hasWord(code) && !PAGE.test(code) && !/^(?:[smy]\/[^/]*\/|api\/v\d)/.test(code);
const FOLDER = new RegExp(`^(?!\\$)(?:~\\/|(?:\\.{1,2}\\/)+)?(?:${PART}\\/)+$`);

/** The last parts of a path, the very last first and without the line in it: what so many do not tell apart, more would not either. */
const partsOf = (path: string): string[] => path.replace(AT, "").replace(/^(?:\.[\\/])+/, "").split(/[\\/]+/).filter(Boolean).reverse();
const MOST = 12;
/** One of such a name is not another one written short. */
const EVERYWHERE = new RegExp(`^(?:(?:${COMMON})\\.\\w+|${NAMES})$`, "i");
/**
 * The ends that files of different folders have in common, for `nameFrom`: `index.ts` where `api/index.ts` and
 * `web/index.ts` are among them. One that is the end of another is the same file, written short, but where all of them
 * are `whole` paths.
 */
export function sharedEnds(paths: Iterable<string>, whole = false): string {
  const before = new Map<string, string>(), shared = new Set<string>();
  for (const path of paths) {
    const parts = partsOf(path);
    let end = "";
    // where it begins tells it apart too
    if (whole || EVERYWHERE.test(parts[0] ?? "")) parts.push("");
    for (const part of parts.slice(0, MOST)) {
      if (end && (before.get(end) ?? part) !== part) shared.add(`\n${end}\n`);
      before.set(end, part);
      end = `${part}/${end}`;
    }
  }
  return [...shared].join("");
}
/** Where in a path that begins which is shown of it: its name, with as much of the folder as tells it from another with a shared end. What the slash before it says of `/index.html` stays. */
export function nameFrom(path: string, shared: string): number {
  const isShared = (): boolean => shared.includes(`\n${end}\n`);
  let at = path.length, end = "", from = 0;
  while (at > 1 && /[\\/]/.test(path[at - 1]!)) at--;
  for (const part of partsOf(path).slice(0, MOST)) {
    at = Math.max(path.lastIndexOf("/", at - 1), path.lastIndexOf("\\", at - 1));
    if (!end || isShared()) from = at + 1;
    end = `${part}/${end}`;
  }
  // all of it is the end of another one
  if (isShared()) from = at + 1;
  return from === 1 ? 0 : from;
}

/** Whether a piece of code is one file and nothing else: `README.md`, `src/a.ts:12`, `~/My Docs/a.md`. */
export function isPath(code: string): boolean {
  if (code.length >= LONG) return false;
  const signs = plain(code);
  return (WINDOWS.test(signs) || CODE.test(signs)) && hasWord(code) && !COMMAND.test(code) && !isElse(code) && (/[\\/]/.test(code) || isSure(code)) && signs.split(" ").filter((word) => CODE.test(word)).length < 2;
}
