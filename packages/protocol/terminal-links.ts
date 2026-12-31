const NAME = "\\p{L}\\p{N}\\p{M}_";
/** What Korean writes right behind a word, and never by itself. */
export const PARTICLE = "(?:입니다|이에요|예요|이라고|라고|이고|이며|에서는|에서도|에서|에는|에도|에|으로|로|까지|부터|처럼|와|과|의|이|가|은|는|을|를|도|만)";
// Match the character before the link as well, without lookbehind. Group 1 is the link, group 2 its path.
const FILE_PATH = new RegExp(`(?:^|[^${NAME}/.@~:-])(((?:~\\/|\\.{1,2}\\/|\\/)?(?:[${NAME}@.+-]+\\/)*[${NAME}@+-][${NAME}@.+-]*\\.[A-Za-z0-9]{1,8})(?::\\d+(?::\\d+)?|#L\\d+(?:-L?\\d+)?)?)(?:(?![${NAME}/])|(?=${PARTICLE}(?![${NAME}/])))`, "gu");
const CALL = /\s*\((?!\d+(?:,\d+)?\))/y;

/** URI schemes the browser considers web links. Copy hints show the same schemes without opening them. */
export function isWebLink(uri: string): boolean {
  return /^https?:\/\//i.test(uri);
}

/** URI spans that must not also be mistaken for paths. */
export function addressSpans(text: string): [number, number][] {
  const spans: [number, number][] = [];
  let end = 0;
  for (let at = text.indexOf("://"); at !== -1; at = text.indexOf("://", end)) {
    let start = at;
    while (start > end && !/\s/.test(text.charAt(start - 1))) start--;
    end = at + 3;
    while (end < text.length && !/\s/.test(text.charAt(end))) end++;
    spans.push([start, end]);
  }
  return spans;
}

/**
 * A bare dotted name that is code or a host, not a file: what agents write in backticks all the
 * time (`process.env`, `Math.random`, `tool.monitor`). Named one
 * by one, not by the word before the dot: `tool.vue`, `os.conf` and `std.lock` are files, and
 * so is anything else with an extension, as a list of extensions always misses some.
 */
const CODE_NAME = /^(?:process\.(?:env|argv|cwd|exit|platform|stdout|stderr|stdin)(?:\.\w+)?|Math\.(?:random|floor|ceil|round|max|min|abs|pow|sqrt|trunc|sign)|JSON\.(?:parse|stringify)|console\.(?:log|error|warn|info|debug)|Object\.(?:keys|values|entries|assign|freeze)|Array\.(?:from|isArray)|Promise\.(?:all|race|any|allSettled|resolve|reject)|Number\.(?:isFinite|isInteger|parseInt|parseFloat)|tool\.(?:monitor|read|bash|grep|write|edit)|os\.(?:path|environ|getcwd|getenv)|sys\.(?:argv|path|exit|stdout|stderr)|window\.(?:location|history|open)|document\.(?:body|title|cookie))$/;
export function isCodeName(name: string): boolean {
  return !name.includes("/") && CODE_NAME.test(name);
}

export function* terminalPathMatches(text: string, bare: boolean) {
  const spans = addressSpans(text);
  let span = 0;
  for (const found of text.matchAll(FILE_PATH)) {
    const [, link, path] = found;
    if (!link || !path) continue;
    const index = found.index + found[0].length - link.length;
    const folder = path.includes("/");
    if ((!folder && !bare) || !/\p{L}/u.test(path.replace(/\.[A-Za-z0-9]{1,8}$/, ""))) continue;
    if (/^v?\d+(?:\.\d+)+$/.test(path)) continue;
    CALL.lastIndex = index + link.length;
    if (CALL.test(text)) continue;
    let current = spans[span];
    while (current && current[1] <= index) current = spans[++span];
    if (current && current[0] <= index) continue;
    yield { index, link, path, folder };
  }
}
