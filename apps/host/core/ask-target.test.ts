import { afterEach, expect, it, mock, spyOn } from "bun:test";
import type { SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import * as store from "../agents/agy/agy-store.ts";
import * as herdr from "../herdr/client.ts";
import { askTarget } from "./ask-target.ts";
import * as targets from "./session-targets.ts";

afterEach(() => { mock.restore(); });

const snapshot = { herdr_lifetime: "r1", workspaces: [{ workspace_id: "w" }], tabs: [], agents: [],
  panes: [{ pane_id: "A", terminal_id: "term-A", workspace_id: "w", tab_id: "t", agent: "agy", agent_status: "working", agent_session: null }] } as unknown as SessionSnapshot;

it("names no conversation of an Antigravity that switched while it was looked at", async () => {
  let shows = "talk-1";
  spyOn(store, "readAgyStore").mockImplementation(async () => ({ session: shows }) as store.AgyStore);
  spyOn(herdr, "paneProcessInfo").mockResolvedValue({ pane_id: "A", shell_pid: 1, foreground_processes: [{ pid: 2, name: "agy", argv: ["agy"] }] } as never);
  let next = "talk-1";
  // the binding is a digest of what the terminal showed when it was made
  spyOn(targets, "confirmedTargets").mockImplementation(async () => { const binding = `digest of ${shows}`; shows = next; return { A: binding }; });
  expect(await askTarget(snapshot, "A")).toMatchObject({ binding: "digest of talk-1", conversation: JSON.stringify(["term-A", "agy", "talk-1"]) });
  next = "talk-2";
  expect(await askTarget(snapshot, "A")).toBeNull();
  expect(await askTarget(snapshot, "A")).toMatchObject({ binding: "digest of talk-2", conversation: JSON.stringify(["term-A", "agy", "talk-2"]) });
});
