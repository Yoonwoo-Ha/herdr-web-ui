import { AGENTS } from "../agents/index.ts";
import type { Runtime } from "./runtime.ts";

type Exec = NonNullable<Runtime["exec"]>;

/** Asks the shell of whoever has that machine, with all that their own files give it: many a program is known to it alone. */
const ASK = 'PATH=$PATH:$HOME/.local/bin; export PATH; exec "${SHELL:-/bin/sh}" -ilc "$1"';
/** Its answers stand behind this. What else it says as it starts is none. */
const SAYS = "ovis:";
/** The home, a program by its whole path, or a short name for one: that is a command, of which only a single plain word is a path for sure. */
const ANSWER = new RegExp(`^${SAYS}(?:home (/.*)/\\.|([\\w-]+) (?:(/(?:.*/)?\\2)|(?:alias )?[\\w-]+='?((?:~|/)[\\w./+@-]*/[\\w.+@-]+)'?))$`, "gm");

const known = new WeakMap<Exec, { at: number; places: Promise<Map<string, string>> }>();
/** By its name, where each agent's program is on that machine: the whole path, as on this PC. Looked for again after a minute, or sooner for whoever went to install one. */
export function placesThere(exec: Exec, fresh = false): Promise<Map<string, string>> {
  let before = known.get(exec);
  if (!before || Date.now() - before.at > (fresh ? 3_000 : 60_000)) {
    known.set(exec, before = { at: Date.now(), places: find(exec) });
    // one that was not reached is asked again
    before.places.catch(() => known.delete(exec));
  }
  return before.places;
}

async function find(exec: Exec): Promise<Map<string, string>> {
  const programs = new Set(AGENTS.flatMap((agent) => agent.start?.({})[0] ?? []));
  const { out } = await exec(["/bin/sh", "-c", ASK, "sh", ["echo", `echo "${SAYS}home $HOME/."`, ...Array.from(programs, (program) => `echo "${SAYS}${program} $(command -v ${program})"`)].join("; ")]);
  const said = [...out.toString().matchAll(ANSWER)], home = said.find(([, home]) => home)?.[1] ?? "~";
  return new Map(said.flatMap(([, , name = "", path, short]) => programs.has(name) ? [[name, path ?? short!.replace(/^~/, () => home)]] : []));
}

/** What `isHeld` of work.ts looks at, on that machine: each program that this shell waits for without a job of its own, and what that reads. */
const HELD = `cd "/proc/$1" || exit 1
job() { IFS= read -r l < "/proc/$1/stat" && l=\${l##*)} && set -- $l && echo "$3"; }
own=$(readlink fd/0); job=$(job "$1")
for pid in $(cat "task/$1/children"); do
  [ "$(job "$pid")" = "$job" ] || continue
  in=$(readlink "/proc/$pid/fd/0") && [ "$in" != "$own" ] || exit 0
  ls -l "/proc/$pid/fd" | grep -q ' -> /dev/tty$' && exit 0
done
exit 1`;
/** Whether something that its start-up files began reads the terminal in place of that shell. Where that machine cannot say so, as a Mac, none is taken to. */
export const heldThere = (exec: Exec, shell: number): Promise<boolean> => exec(["/bin/sh", "-c", HELD, "sh", String(shell)]).then(({ code }) => code === 0, () => false);

const FOLDER = `case $1 in "~"|"~/"*) set -- "$HOME\${1#"~"}" ;; esac
case $1 in /*) cd -- "$1" && pwd -P ;; *) exit 1 ;; esac`;
/** A folder of that machine by the name that a shell in it has for it; null where there is none. */
export async function folderThere(exec: Exec, folder: string): Promise<string | null> {
  const { code, out } = await exec(["/bin/sh", "-c", FOLDER, "sh", folder]);
  return code === 0 ? out.toString().replace(/\n$/, "") : null;
}
