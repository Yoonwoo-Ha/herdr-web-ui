import { useEffect, useState } from "react";

import type { GitHubCliAccount, GitHubCliStatus } from "../../../../packages/protocol/pull-request.ts";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import { host } from "../../../../next/bridge/lib/host.ts";

/** Settings → GitHub asks only the PCs it can reach now: one offline has no gh to read */
export function githubCliPcs(machines: readonly Pick<Machine, "id" | "name" | "state">[]): { id: string; name: string }[] {
  return machines.filter((machine) => machine.state === "connected").map(({ id, name }) => ({ id, name }));
}

/** the accounts gh uses: the active one of each host, or every one an older gh lists without saying */
export function shownAccounts(accounts: readonly GitHubCliAccount[]): GitHubCliAccount[] {
  const active = accounts.filter((account) => account.active);
  return active.length > 0 ? active : [...accounts];
}

export type GitHubCliRead = { kind: "loading" } | { kind: "failed" } | { kind: "read"; status: GitHubCliStatus };

/** what `gh auth status` says on the PC, read once a page shows its row (GET /api/workspace/github/status) */
export function useGitHubCliStatus(machineId: string): GitHubCliRead {
  const [read, setRead] = useState<GitHubCliRead>({ kind: "loading" });
  useEffect(() => {
    const controller = new AbortController();
    setRead({ kind: "loading" });
    host.files.fetchGitHubStatus(machineId, controller.signal).then(
      (status) => { if (!controller.signal.aborted) setRead({ kind: "read", status }); },
      () => { if (!controller.signal.aborted) setRead({ kind: "failed" }); },
    );
    return () => controller.abort();
  }, [machineId]);
  return read;
}

/** opens the PC's sign-in tab (packages/protocol/pull-request.ts GITHUB_SIGN_IN_COMMAND) and answers its pane */
export async function startGitHubSignIn(machineId: string): Promise<string> {
  return (await host.files.startGitHubSignIn({}, machineId)).pane_id;
}
