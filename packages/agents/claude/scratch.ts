import { stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";

/**
 * The folder in which Claude Code keeps what it writes for this conversation outside of the project, and from which it names that, as in
 * `scratchpad/x.md`: `<tmp>/claude-<uid>/<project>/<session>`. None on Windows, which has no such number, and none that another person made
 * first where all have one folder for passing things.
 */
export async function scratch(record: string): Promise<string | null> {
  const uid = process.getuid?.(), session = basename(record, ".jsonl");
  if (uid === undefined || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(session)) return null;
  for (const passing of new Set([tmpdir(), "/tmp"])) {
    const own = join(passing, `claude-${uid}`), folder = join(own, basename(dirname(record)), session);
    if (await Promise.all([stat(own), stat(folder)]).then(([owner, own]) => owner.uid === uid && own.isDirectory(), () => false)) return folder;
  }
  return null;
}
