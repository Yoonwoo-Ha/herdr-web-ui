import { STORED_SESSION_ARG, STORED_SESSION_ID, type SessionHistoryAgent } from "../../../../packages/protocol/session-history.ts";

/** The very same syntax produces an Earlier sessions launch and identifies it for the live-pane lock. */
export function sessionResume(agent: SessionHistoryAgent, ...aliases: string[]) {
  const flag = STORED_SESSION_ARG[agent];
  return {
    argv: (id: string) => STORED_SESSION_ID.test(id) ? [agent, flag, id] : null,
    session(args: readonly string[]): string | null {
      for (const [at, arg] of args.entries()) {
        if (arg === "--") break;
        const equal = arg.indexOf("=");
        const key = equal < 0 ? arg : arg.slice(0, equal);
        if (key !== flag && !aliases.includes(key)) continue;
        const id = equal < 0 ? args[at + 1] : arg.slice(equal + 1);
        if (id !== undefined && STORED_SESSION_ID.test(id)) return id;
      }
      return null;
    },
  };
}
