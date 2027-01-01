import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fc } from "../protocol/property.test-helpers.ts";
import { herdr } from "./herdr.ts";

let folder: string, server: { stop(now: boolean): void }, answer: object;
const socketIn = (folder: string): string => process.platform === "win32" ? `\\\\.\\pipe\\ovis-test-${crypto.randomUUID()}` : join(folder, "herdr.sock");
let socket: string;
beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), "herdr-"));
  socket = socketIn(folder);
  server = Bun.listen({ unix: socket, socket: { data(connection, line) { connection.write(`${JSON.stringify({ id: (JSON.parse(line.toString()) as { id: string }).id, result: answer })}\n`); } } });
});
afterAll(() => { server.stop(true); rmSync(folder, { recursive: true, force: true }); });

/** One pane, with what herdr says of it and of its agent. */
function holds(pane: object, agent: object | null, workspace: object = {}): void {
  const its = { pane_id: "w1:p1", terminal_id: "t1", tab_id: "w1:t1", workspace_id: "w1" };
  answer = { snapshot: { version: "0.9.5", focused_pane_id: "w1:p1", workspaces: [{ workspace_id: "w1", label: "shop", active_tab_id: "w1:t1", ...workspace }], tabs: [{ tab_id: "w1:t1", workspace_id: "w1", label: "1" }],
    layouts: [{ tab_id: "w1:t1", zoomed: false, focused_pane_id: "w1:p1", panes: [{ pane_id: "w1:p1" }], splits: [] }], panes: [{ ...its, agent: agent && "claude", agent_status: "idle", cwd: "/shop", ...pane }], agents: agent ? [{ ...its, agent: "claude", agent_status: "idle", state_change_seq: 1, ...agent }] : [] } };
}

test("a launcher can group a workspace in the background without sharing any of its metadata", async () => {
  for (const role of [" BACKGROUND ", "foreground", 1, undefined]) {
    holds({}, null, { tokens: { role, note: "private words" } });
    const { workspaces } = await herdr(socket).read();
    expect(workspaces[0]?.background).toBe(role === " BACKGROUND " ? true : undefined);
    expect(JSON.stringify(workspaces)).not.toContain("private words");
  }
});

const NAMES = ["quota", "eta", "progress", "role"], value = fc.constantFrom<unknown>("5h 95% · Wk 67%", "3/7", " soon ", "곧 끝나요", "", "  ", 12, null, { a: 1 });
const tokens = fc.option(fc.dictionary(fc.constantFrom(...NAMES), value), { nil: undefined }), line = fc.option(fc.constantFrom("needs a login · 8m ago", " builds ", ""), { nil: undefined });

test("What plugins of herdr attach to a pane is told with it, their line for its agent first and then each value that herdr's own list has, in that order, and nothing is made up (#1341, #1402)", async () => {
  await fc.assert(fc.asyncProperty(tokens, tokens, line, fc.boolean(), fc.shuffledSubarray(NAMES), async (ofPane, ofAgent, said, hasAgent, rows) => {
    holds({ ...ofPane && { tokens: ofPane } }, hasAgent ? { ...ofAgent && { tokens: ofAgent }, ...said !== undefined && { display_agent: said } } : null);
    const shown = (all: Readonly<Record<string, unknown>>): string[] => rows.flatMap((name) => { const one = all[name]; return typeof one === "string" && one.trim() ? [one.trim()] : []; }), asked: (string | null)[] = [];
    const { panes: [pane] } = await herdr(socket, undefined, false, null, null, undefined, (agent, all) => { asked.push(agent); return shown(all); }).read();
    // the pane has them, or else its agent, as in herdr
    const wanted = [...hasAgent && said?.trim() ? [said.trim()] : [], ...shown(ofPane ?? (hasAgent ? ofAgent : undefined) ?? {})];
    expect(pane!.notes ?? []).toEqual(wanted);
    // herdr has rows of its own for each kind of agent
    expect(asked).toEqual([hasAgent ? "claude" : null]);
  }), { numRuns: 100, examples: [[{ quota: "5h 95% · Wk 67%" }, undefined, undefined, true, ["quota"]]] });
});
