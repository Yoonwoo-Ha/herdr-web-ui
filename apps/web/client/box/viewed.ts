import { useState } from "react";
import type { Changes } from "../../../../packages/wire/v1.ts";
import { remember } from "../remember.ts";
import { fields, saved } from "../settings.ts";

type Changed = Changes["files"][number];
/** By repository and what it is compared with, the files somebody has read here, each as it was then. */
const KEY = "ovis:next-read-changes", MOST = 30;

/** Which of the changed files are read. One that changes again is not any more. */
export function useViewed(of: string) {
  const [, again] = useState(0), all = fields(saved(KEY)), read = fields(all[of]);
  return {
    // an older PC does not say how a file is
    can: ({ now }: Changed): boolean => now !== undefined,
    is: ({ path, now }: Changed): boolean => now !== undefined && read[path] === now,
    /** `files`: all that there are, where nobody cut the list: of others nothing is kept. */
    set({ path, now }: Changed, on: boolean, files: readonly Changed[] | null): void {
      const { [of]: before, ...others } = fields(saved(KEY)), { [path]: _, ...kept } = fields(before), rest = Object.fromEntries(Object.entries(kept).filter(([name]) => !files || files.some((file) => file.path === name)));
      // the one that was read in last stands behind the others
      remember(KEY, JSON.stringify(Object.fromEntries([...Object.entries(others).slice(1 - MOST), [of, on ? { ...rest, [path]: now } : rest]])));
      again((n) => n + 1);
    },
  };
}
