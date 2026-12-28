/** What browsers show as a picture by its name, though not each of them all: Safari alone has HEIC and TIFF. */
export const PICTURE = /\.(?:png|jpe?g|jfif|gif|webp|avif|bmp|tiff?|hei[cf]|ico|svg)$/i;

/**
 * A file that went with a message stands after its words, on a line of its own (next/server/talk.ts), several pictures with
 * their numbers: the whole path, by the name it was put there with (next/server/upload.ts). With anything else on the line,
 * before the path or behind it, these are somebody's words, `/review shop/.ovis/…` too: a folder may have blanks in its name,
 * but none at the very top of a disk without a letter.
 */
const LINE = /^(?:Image (\d+): )?(?!.*[\s"'][\\/])((?:[A-Za-z]:|[\\/]{1,2}[^\s\\/]+)[\\/](?:.*[\\/])?\.ovis[\\/][\da-f]{8}-[\p{L}\p{N}._-]+)$/u;

/** One in a folder that OVIS_PASTE_DIR names (next/server/upload.ts). It counts only where the words have the label of a picture that lies there. */
const ELSEWHERE = /^(?:Image (\d+): )?((?:[A-Za-z]:)?[\\/](?:.*[\\/])?[\da-f]{8}-[\p{L}\p{N}._-]+)$/u;

/** The sign before that path, by which an agent takes the file in itself, and the quotes around one with a blank (`behindAt` in next/agents/agent.ts). */
const BEHIND = /^(Image \d+: )?@(?:"([^"]*)"|(?!")(\S*))$/;

/**
 * A picture that was sent from today's screens stands among the words, `@` before its path (apps/host/services/files/paste.ts).
 * A blank in the path is one of a folder only on the way to a `.ovis`: elsewhere `@/etc/hosts` and a file named later are two.
 */
const AMONG = /(^|\s)@((?:[A-Za-z]:)?[\\/](?:(?:(?!\s(?:@\S|~?[\\/]|[A-Za-z]:[\\/]))[^\r\n\t]){0,1024}?[\\/]\.ovis[\\/]|(?:\S{0,1024}[\\/])?)[^\s\\/]*-\d{8}-\d{6}-[\da-f]{8}\.(?:png|jpe?g|gif|webp))(?=\s|$)/g;

/**
 * What somebody wrote, and the files they sent along, with the `numbers` that pictures have in the words. One that stood there by
 * its path has its label instead, or stays as it is where nobody `draws` it. `own`: the words with all that stood among them, as for a copy.
 */
export function attachedIn(text: string, draws: (path: string) => boolean): { words: string; own: string; files: string[]; numbers: ReadonlyMap<string, number> } {
  const lines = text.trimEnd().split("\n"), behind: string[] = [], files: string[] = [], numbers = new Map<string, number>();
  const bare = (line: string): string => line.trimEnd().replace(BEHIND, "$1$2$3"), folderOf = (path: string): string => path.replace(/[^\\/]*$/, ""), folders = new Set<string>();
  for (let at = lines.length - 1, file; at >= 0 && (file = ELSEWHERE.exec(bare(lines[at]!)) ?? LINE.exec(bare(lines[at]!))); at--) if (file[1] && text.includes(`[Image #${file[1]}]`)) folders.add(folderOf(file[2]!));
  const sent = (line: string): RegExpExecArray | null => { const other = ELSEWHERE.exec(line); return LINE.exec(line) ?? (other && folders.has(folderOf(other[2]!)) ? other : null); };
  for (let file; (file = sent(bare(lines.at(-1) ?? ""))); lines.pop()) { behind.unshift(file[2]!); if (file[1]) numbers.set(file[2]!, Number(file[1])); }
  const own = behind.length > 0 ? lines.join("\n").trimEnd() : text;
  const words = own.replace(AMONG, (whole: string, gap: string, path: string) => {
    if (!draws(path)) return whole;
    let n = numbers.get(path) ?? 1;
    if (!files.includes(path)) {
      // a line of its own may have that number already, or somebody's words
      for (const taken = new Set([...numbers.values(), ...labelled(own)]); taken.has(n); n++);
      files.push(path);
      numbers.set(path, n);
    }
    return `${gap}[Image #${n}]`;
  });
  const drawn = new Set([...numbers].flatMap(([path, n]) => draws(path) ? [n] : []));
  return { words: NAMED.test(words) && labelled(words).every((n) => drawn.has(n)) ? "" : words, own, files: [...files, ...behind], numbers };
}
const labelled = (text: string): number[] => Array.from(text.matchAll(/\[Image #(\d+)\]/g), ([, n]) => Number(n));
/** The labels of pictures and nothing else, ours or those that Claude Code writes: the pictures are drawn, and need no second bubble. */
export const NAMED = /^\s*(?:\[Image #\d+\]\s*)+$/;
/** What it was called where it came from. */
export const sentAs = (path: string): string => path.replace(/^.*[\\/](?:[\da-f]{8}-)?/, "").replace(/(.)-\d{8}-\d{6}-[\da-f]{8}(?=\.\w+$)/, "$1");
