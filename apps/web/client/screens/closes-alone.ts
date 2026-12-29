import type { Workspace } from "../../../../packages/wire/v1.ts";

/** Whether the PC of `all` closes a workspace whose worktrees stay open. herdr keeps the last one of a repository's own folder while it knows of any (`keepsWorktrees` in server/herdr.ts). */
export function closesAlone({ id, repo }: Workspace, all: readonly Workspace[], runtime: string | undefined): boolean {
  if (runtime === "herdr-core" || !repo?.told) return true;
  const others = all.flatMap((one) => one.id !== id && one.repo?.told && one.repo.id === repo.id ? [one.repo] : []);
  return others.length === 0 || others.some(({ linked }) => !linked);
}
