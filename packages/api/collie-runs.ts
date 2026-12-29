import { closeSync, constants, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, renameSync, statSync, writeSync } from "node:fs";
import { join } from "node:path";
import { writePrivate } from "./private.ts";
import { quoted } from "./speaks.ts";

/** So much of what a command says is told, from its end; once it has said so much, or runs so long, it is ended. */
const MOST_TOLD = 60_000, MOST_SAID = 10_000_000, USUAL_MS = 120_000, LONGEST_MS = 3_600_000;
/** Between two looks at it; so long it may take to begin, and to end once it is told to. */
const LOOK_MS = 50, BEGINS_MS = 15_000, LATE_MS = 8_000, ENDS_MS = 4_000;

/**
 * Runs one command, and stays beside it: only who began it can tell for certain that its number is its own still. It ends all of
 * the command's group once the command itself has ended, for nobody would hold what it left there any more, and once somebody has written `stop`, once it lasts or says too much, also while no Ovis runs, and with the shell
 * that began it, in a group of its own too: whoever ends all of the shell's leaves it there to do that. `why` and `code` are
 * there whole or not at all. The pipe `beside` is open as long as it lives: a number would seem to live on until the shell looks.
 */
const BESIDE = String.raw`
use POSIX ":sys_wait_h"; delete @ENV{"PERL_BADLANG", "D"}; my ($c) = @ARGV; my $shell = getppid(); setpgrp(0, 0); my ($why, $since) = ("", time);
sub puts { my ($name, $text) = @_; open(my $f, ">", "$c/$name.new") or return; print $f $text; close $f; rename("$c/$name.new", "$c/$name"); }
my $most = do { open(my $f, "<", "$c/seconds") or exit; <$f> + 0 }; my $command = do { local $/; open(my $f, "<", "$c/command") or exit; <$f> };
POSIX::mkfifo("$c/beside.new", 0600) or exit; open(my $here, "+<", "$c/beside.new") or exit; puts("own", $$); rename("$c/beside.new", "$c/beside"); if (-e "$c/stop") { puts("why", "stop"); puts("code", 143); exit }
defined(my $its = fork) or exit;
if (!$its) { setpgrp(0, 0); $SIG{$_} = "DEFAULT" for qw(HUP TERM INT); exec("/bin/sh", "-c", $command); exit 127 }
setpgrp($its, $its); puts("group", $its); my $gone = 0; $SIG{$_} = sub { $gone = 1 } for qw(HUP TERM INT); my $told = 0;
while (waitpid($its, WNOHANG) == 0) {
  $why ||= $gone || getppid() != $shell ? "gone" : -e "$c/stop" ? "stop" : time - $since > $most ? "long" : (-s "$c/out" || 0) > MOST ? "much" : "";
  if ($why) { kill($told && time - $told >= 2 ? "KILL" : "TERM", -$its); $told ||= time }
  select(undef, undef, undef, 0.05);
}
my $end = $? & 127 ? 128 + ($? & 127) : $? >> 8; $why ||= "stop" if -e "$c/stop"; $why ||= "long" if $? & 127 && time - $since > $most; if (!$why && kill(0, -$its)) { kill("TERM", -$its); for (1 .. 20) { last unless kill(0, -$its); select(undef, undef, undef, 0.05) } } kill("KILL", -$its); puts("why", $why); puts("code", $end);
`.replace("MOST", `${MOST_SAID}`);
/**
 * What the shell in the terminal of an agent does beside it: it waits at a pipe for the name of a command that Ovis wrote down, and
 * has it run as the person would, in a group of processes of its own. It outlives Ovis with that terminal. By the shells and the
 * `perl` that every Linux and Mac has. The pipe is there once somebody reads from it. `PERL_BADLANG`: where a language is set that
 * the PC has not, `perl` would say so in what the command says.
 */
export const RUNNER = `(mkdir -m 700 "$D/runs" && mkfifo -m 600 "$D/runs/new" && exec 3<>"$D/runs/new" && mv "$D/runs/new" "$D/runs/next" || exit
while read -r n <&3; do
  c="$D/runs/$n"; [ -f "$c/command" ] && mkdir "$c/begun" 2> /dev/null || continue
  PERL_BADLANG=0 perl -e ${quoted(BESIDE)} "$c" < /dev/null > "$c/out" 2>&1 3<&- &
done) & R=$!`;

export interface Ran { text: string; isError: boolean }
const read = (path: string): string | null => { try { return readFileSync(path, "utf8"); } catch { return null; } };
/** When this file was last changed; never, where it is not there. */
const changed = (path: string): number => statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? Infinity;
/** Whether somebody has this pipe open to read from. */
const isRead = (pipe: string): boolean => { try { closeSync(openSync(pipe, constants.O_WRONLY | constants.O_NONBLOCK)); return true; } catch { return false; } };
/** What stands at the end of a file, and how much there is in all. */
function endOf(path: string): { text: string; size: number } {
  let file: number | undefined;
  try {
    file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const { size } = fstatSync(file), bytes = Buffer.alloc(Math.min(size, MOST_TOLD)), got = readSync(file, bytes, 0, bytes.length, size - bytes.length);
    return { text: bytes.subarray(0, got).toString().replace(/^\uFFFD+/, ""), size };
  } catch { return { text: "", size: 0 }; } finally { if (file !== undefined) closeSync(file); }
}

/** The commands of one start of an agent; `run` is the folder of that. */
export class Runs {
  readonly #folder: string;
  constructor(run: string) { this.#folder = join(run, "runs"); }

  /** Writes a command down and has it run in `home`, `ms` long at most. */
  begin(name: string, command: string, home: string, ms = USUAL_MS): void {
    const its = join(this.#folder, name);
    try {
      mkdirSync(its, { mode: 0o700 });
      writePrivate(join(its, "seconds"), `${Math.ceil(Math.min(Math.max(ms, 1_000), LONGEST_MS) / 1_000)}`);
      writePrivate(join(its, "new"), `cd ${quoted(home)} || exit\n${command}`);
      const pipe = openSync(join(this.#folder, "next"), constants.O_WRONLY | constants.O_NONBLOCK);
      try { renameSync(join(its, "new"), join(its, "command")); writeSync(pipe, `${name}\n`); } finally { closeSync(pipe); }
    } catch (error) { console.error("A command of Collie could not be begun:", error); }
  }
  /** Has Ovis itself do something, and writes down like that of a command what came of it. One whose Ovis ends in the middle is one that nobody knows of. */
  async does(name: string, act: () => string | Promise<string>): Promise<void> {
    const its = join(this.#folder, name);
    try {
      mkdirSync(join(its, "begun"), { recursive: true, mode: 0o700 });
      let text: string, why = "";
      try { text = await act(); } catch (error) { [text, why] = [error instanceof Error ? error.message : String(error), "failed"]; }
      for (const [file, said] of [["out", text], ["why", why], ["code", why ? "1" : "0"]] as const) writePrivate(join(its, file), said);
    } catch (error) { console.error("What Collie did could not be written down:", error); }
  }
  /** Has it ended, or never begun. */
  stop(name: string): void { try { writePrivate(join(this.#folder, name, "stop"), ""); mkdirSync(join(this.#folder, name, "begun")); writePrivate(join(this.#folder, name, "never"), ""); } catch { /* it has begun, or was never there */ } }

  /** What it has said so far. */
  now(name: string): string { return endOf(join(this.#folder, name, "out")).text; }
  /** What came of it, also of one that an Ovis before this one began. `leaves`: Ovis ends, and it goes on for the next one: null then. `isLeft`: nobody does it any more, whether it is over or not. */
  async over(name: string, leaves: () => boolean = () => false, isLeft = false): Promise<Ran | null> {
    const its = join(this.#folder, name), of = (file: string): string => join(its, file), since = Date.now();
    let code: string | null = null, why: string | null = null, forced = 0;
    for (; (code = read(of("code"))) === null; await Bun.sleep(LOOK_MS)) {
      if (leaves()) return null;
      if (isLeft && existsSync(of("begun"))) { why = "unknown"; break; }
      const isBegun = existsSync(of("begun"));
      if (!isBegun && !existsSync(of("command"))) return { text: "It was not begun, as Ovis ended or something failed just then.", isError: true };
      if (existsSync(of("never"))) return { text: `${SAYS["stop"]} It had not begun.`, isError: true };
      // who is beside it ends with the shell, a moment later
      const waits = Date.now() - since, ended = Math.min(changed(of("stop")), changed(of("beside")) + Number(read(of("seconds")) ?? 0) * 1_000);
      // a command may hold who is beside it, and that one has not done its part: both numbers are their own, as it has let go of neither
      if (forced === 0 && Date.now() - ended > LATE_MS && isRead(of("beside"))) { forced = Date.now(); this.#frees(its); }
      if (forced > 0 && Date.now() - forced > ENDS_MS) { why = "unknown"; break; }
      const isBeside = existsSync(of("beside")), isAlone = isBeside && !isRead(of("beside")) && read(of("code")) === null;
      if (isAlone || (this.#isGone && waits > ENDS_MS) || (!isBeside && waits > BEGINS_MS)) { this.stop(name); why = "unknown"; break; }
    }
    why ??= read(of("why")) ?? "";
    const { text, size } = endOf(of("out")), ended = why === "failed" ? "" : SAYS[why] ?? (code?.trim() === "0" ? "" : `It ended with ${code?.trim()}.`);
    return { text: [size > MOST_TOLD ? `(${size} bytes in all, this is the end of them)` : "", text, ended].filter(Boolean).join("\n") || "It said nothing.", isError: why !== "" || ended !== "" };
  }
  /** Ends the command by force, and has who is beside it go on. */
  #frees(its: string): void {
    for (const [file, sign] of [["group", "SIGKILL"], ["own", "SIGCONT"]] as const) { const group = Number(read(join(its, file))); if (group > 1) try { process.kill(-group, sign); } catch { /* it has ended */ } }
  }
  /** Whether the shell that runs them is gone. */
  get #isGone(): boolean { return !isRead(join(this.#folder, "next")); }
}
const SAYS: Readonly<Record<string, string>> = {
  stop: "The person stopped it.", long: "It was ended, as its time was over. Take more time for it, or hand on what goes on for long.", much: "It was ended, as it said too much.",
  gone: "It was ended with the terminal it ran in.", unknown: "Nobody knows how it ended: it may have been done, in part or not at all, or go on still. Look before you do it once more.",
};
