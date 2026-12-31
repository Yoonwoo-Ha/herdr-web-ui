import type { Checkout, Reads } from "./repos.ts";
import type { Runtime } from "./runtime.ts";

/**
 * For each folder the checkout that it is in, the folder of its HEAD, that of the repository where this is another one, and
 * what HEAD says: as `checkoutOf` finds them, and nothing of git is started, which a Mac without its tools offers to
 * install. Each ends with a NUL, which no path has.
 */
const LOOK = `cr=$(printf '\\r')
line() { l=; [ -f "$1" ] && { IFS= read -r l < "$1" || :; } && l=\${l%"$cr"} && [ -n "$l" ]; }
real() { (cd -P -- "$1" 2>/dev/null && pwd -P) || printf '%s\\n' "$1"; }
for top do
  top=$(real "$top"); common=
  while :; do
    git=\${top%/}/.git
    line "$git/HEAD" && break
    if line "$git"; then
      case $l in "gitdir:"*) git=\${l#gitdir:}; git=\${git#"\${git%%[! ]*}"} ;; *) git= ;; esac
      case $git in //* | "") git=/dev/null ;; /*) ;; *) git=$top/$git ;; esac
      line "$git/HEAD" && break
    fi
    case $top in */*[!/]*) top=\${top%/*}; top=\${top:-/} ;; *) printf '\\000\\000\\000\\000'; continue 2 ;; esac
  done
  head=$l
  if line "$git/commondir"; then case $l in /*) ;; *) l=$git/$l ;; esac; common=$(real "$l"); fi
  printf '%s\\000%s\\000%s\\000%s\\000' "$top" "$(real "$git")" "$common" "$head"
done`;
/** It takes a program over there each time. */
const HOLDS_MS = 30_000;

/** The repositories of another machine, which its own shell reads, those that are asked for together in one go. */
export class ReposThere implements Reads {
  readonly holdsMs = HOLDS_MS;
  #asked: { folders: string[]; found: Promise<(Checkout | null)[]> } | undefined;
  constructor(private readonly exec: NonNullable<Runtime["exec"]>) {}

  async look(folder: string): Promise<Checkout | null> {
    if (!this.#asked) { const folders: string[] = []; this.#asked = { folders, found: Promise.resolve().then(() => { this.#asked = undefined; return this.#run(folders); }) }; }
    const { folders, found } = this.#asked, at = folders.push(folder) - 1;
    return (await found)[at] ?? null;
  }
  async again({ top, repo }: Checkout): Promise<Checkout | null> {
    const now = await this.look(top);
    return now?.top === top && now.repo.id === repo.id ? now : null;
  }

  async #run(folders: readonly string[]): Promise<(Checkout | null)[]> {
    const { code, out, cut } = await this.exec(["/bin/sh", "-c", LOOK, "sh", ...folders]), said = out.toString().split("\0");
    if (code !== 0 || cut) throw new Error("The shell of that machine did not read them");
    return folders.map((_, at) => {
      const [top = "", git = "", common = "", head = ""] = said.slice(4 * at);
      return top ? { top, git, named: null, head: head.trim(), repo: { id: common || git, linked: common !== "" } } : null;
    });
  }
}
