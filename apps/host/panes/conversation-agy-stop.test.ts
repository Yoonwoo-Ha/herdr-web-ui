import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { Database } from "bun:sqlite";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HerdrPane, SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import * as agyStore from "../agents/agy/agy-store.ts";
import * as herdr from "../herdr/client.ts";
import * as served from "../runtime/capabilities.ts";
import { HERDR_CORE } from "../runtime/capabilities.ts";
import { paneConversation } from "./conversation.ts";
import { forgetPaneTranscriptState, forgetTranscriptState, noteBinding } from "./transcript-state.ts";

// An Agy turn the person stopped (Esc), read only through paneConversation as Chat reads it: Agy writes no stop to its
// ledger or database before any reply or right after a tool, so only its screen tells the turn is over.
const SESSION = "00000000-0000-4000-8000-000000000001";
const RULE = "\u2500".repeat(60);
const STOP = "  \u23bf  Interrupted \u00b7 What should Antigravity CLI do instead?";
const STATUS = "? for shortcuts                       auto \u00b7 Gemini 4 Neon \u00b7 high";
const screen = (above: string[], bottom = STATUS) => [...above, RULE, ">", RULE, bottom, ""].join("\n");

let root: string, path: string, db: Database;
const add = (index: number, type: string, content = "", extra = {}) => {
  db.query("INSERT OR REPLACE INTO steps(idx) VALUES (?)").run(index);
  appendFileSync(path, JSON.stringify({ step_index: index, type, status: "DONE", created_at: "2026-01-01T00:00:00Z", content, ...extra }) + "\n");
};
const afterTool = () => {
  add(0, "USER_INPUT", "run the build");
  add(1, "PLANNER_RESPONSE", "", { tool_calls: [{ name: "run_command", args: { CommandLine: "make" } }] });
  add(2, "GENERIC", "make: *** [all] Interrupt");
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ovis-agy-stop-"));
  path = join(root, "brain", SESSION, ".system_generated", "logs", "transcript_full.jsonl");
  mkdirSync(join(path, ".."), { recursive: true });
  mkdirSync(join(root, "conversations"));
  db = new Database(join(root, "conversations", `${SESSION}.db`));
  db.exec("PRAGMA synchronous = OFF");
  db.exec("CREATE TABLE steps(idx INTEGER PRIMARY KEY, status INTEGER NOT NULL DEFAULT 3)");
  writeFileSync(path, "");
  forgetTranscriptState();
});
afterEach(() => { db.close(); forgetTranscriptState(); rmSync(root, { recursive: true, force: true }); });

/**
 * One Agy pane as Chat reads it: on herdr its bottom viewport (`visible`, scrolled to the bottom unless `scrolled`), on
 * herdr-core its live screen (`detection`, no scroll told). `during` runs while the live screen is read, `lookup` on each
 * store lookup after it, `drawn` while either screen is read.
 */
async function read(shown: string, options: { core?: boolean; scrolled?: boolean; during?: () => void; lookup?: () => object; paneGet?: (call: number) => void; drawn?: () => void } = {}) {
  const pane = { pane_id: "agy-stop", cwd: root, agent: "agy", agent_status: "working" } as HerdrPane;
  const held = { root, session: SESSION, path, pid: 2, started: "test" };
  let liveRead = false;
  let paneGets = 0;
  const spies = [
    spyOn(herdr, "sessionSnapshot").mockImplementation(async () => ({ panes: [pane], agents: [] }) as unknown as SessionSnapshot),
    spyOn(agyStore, "resolveAgyStore").mockImplementation(async () => (liveRead && options.lookup ? options.lookup() : held) as never),
    spyOn(herdr, "herdrRpc").mockImplementation(async (method: string) => {
      if (method === "pane.get") options.paneGet?.(++paneGets);
      return (method === "pane.get"
        ? { pane: options.core ? pane : { ...pane, scroll: { offset_from_bottom: options.scrolled ? 30 : 0, max_offset_from_bottom: 120, viewport_rows: 40 } } }
        : { process_info: { foreground_processes: [] } }) as never;
    }),
    spyOn(herdr, "paneRead").mockImplementation(async ({ source }: { source?: string }) => {
      if (source === "detection") { liveRead = true; options.during?.(); }
      options.drawn?.();
      return { text: shown } as never;
    }),
    ...(options.core ? [spyOn(served, "capabilities").mockReturnValue(HERDR_CORE)] : []),
  ];
  try { return await paneConversation(pane.pane_id); } finally { for (const spy of spies) spy.mockRestore(); }
}

describe("an Agy turn the person stopped, as Chat reads it", () => {
  it("rests a turn stopped before any reply, on herdr", async () => {
    add(0, "USER_INPUT", "read the figures");
    expect((await read(screen(["> read the figures", STOP]))).activity).toBe("idle");
  });

  it("rests a turn stopped right after a tool ran, on herdr and on herdr-core", async () => {
    afterTool();
    const stopped = screen(["\u25cf Ran 1 command", "  \u23bf  make: *** [all] Interrupt", "", STOP]);
    expect((await read(stopped)).activity).toBe("idle");
    forgetTranscriptState();
    expect((await read(stopped, { core: true })).activity).toBe("idle");
  });

  it("rests a turn whose stop row a narrow pane wrapped", async () => {
    afterTool();
    expect((await read(screen(["  \u23bf  Interrupted \u00b7 What should Antigravity", "     CLI do instead?"]), { core: true })).activity).toBe("idle");
  });

  it("rests a turn stopped under a custom statusLine stacked below Agy's own status row, on herdr and on herdr-core", async () => {
    add(0, "USER_INPUT", "read the figures");
    const stopped = screen(["> read the figures", STOP], `${STATUS}\nGemini 4 Neon (High) \u00b7 Auto \u00b7 ctx 26% \u00b7 5h 4%`);
    expect((await read(stopped)).activity).toBe("idle");
    forgetTranscriptState();
    expect((await read(stopped, { core: true })).activity).toBe("idle");
  });

  it("keeps working when Agy writes a prompt while its screen still shows the stop, on herdr and on herdr-core", async () => {
    // the new prompt is in the ledger and the database before Agy draws it under the stop row
    const prompt = (index: number) => () => add(index, "USER_INPUT", "now read the totals");
    add(0, "USER_INPUT", "read the figures");
    const stopped = screen(["> read the figures", STOP]);
    expect((await read(stopped, { drawn: prompt(1) })).activity).toBe("working");
    forgetTranscriptState();
    expect((await read(stopped, { core: true, drawn: prompt(2) })).activity).toBe("working");
  });

  it("keeps working when Agy rewinds in its database alone while its screen still shows the stop", async () => {
    add(0, "USER_INPUT", "read the figures");
    add(1, "USER_INPUT", "now read the totals");
    const stopped = screen(["> now read the totals", STOP]);
    expect((await read(stopped, { core: true, drawn: () => db.query("DELETE FROM steps WHERE idx = 1").run() })).activity).toBe("working");
    // with nothing written meanwhile, the same screen tells the stop
    forgetTranscriptState();
    expect((await read(stopped, { core: true })).activity).toBe("idle");
  });

  it("keeps working when a custom statusLine replaces Agy's own status row, which no longer tells a rest", async () => {
    add(0, "USER_INPUT", "read the figures");
    expect((await read(screen(["> read the figures", STOP], "Gemini 4 Neon (High) \u00b7 Auto \u00b7 ctx 26% \u00b7 5h 4%"))).activity).toBe("working");
  });

  it("keeps working for another row, a turn running again, or a pane scrolled up", async () => {
    afterTool();
    expect((await read(screen(["\u25cf Ran 1 command", "  \u23bf  Interrupted system call"]))).activity).toBe("working");
    forgetTranscriptState();
    expect((await read(screen([STOP], "esc to cancel")))).toMatchObject({ activity: "working" });
    forgetTranscriptState();
    expect((await read(screen([STOP]), { scrolled: true })).activity).toBe("working");
  });
});

describe("an Agy pane that changes while herdr-core's screen is read for a stop", () => {
  const refused = (shown: string, options: Parameters<typeof read>[1]) => read(shown, { core: true, ...options }).then(() => null, (error: unknown) => error);

  it("returns nothing of the earlier conversation for a pane closed meanwhile, its stop shown or not", async () => {
    afterTool();
    for (const shown of [screen([STOP]), screen(["\u25cf Ran 1 command"])]) {
      forgetTranscriptState();
      expect(await refused(shown, { during: () => forgetPaneTranscriptState("agy-stop") })).toMatchObject({ name: "ConversationUnavailable", message: "no_session_id" });
    }
  });

  it("returns nothing for a pane bound to another transcript meanwhile", async () => {
    afterTool();
    const elsewhere = { source: "agy-transcript", path: join(root, "elsewhere.jsonl") } as never;
    expect(await refused(screen([STOP]), { during: () => noteBinding("agy-stop", elsewhere) })).toMatchObject({ name: "ConversationUnavailable", message: "no_session_id" });
  });

  it("returns nothing for a pane whose Agy holds another store by the end of the read, its stop shown or not", async () => {
    afterTool();
    for (const shown of [screen([STOP]), screen(["\u25cf Ran 1 command"])]) {
      forgetTranscriptState();
      expect(await refused(shown, { lookup: () => ({ root, session: SESSION, path, pid: 3, started: "test" }) })).toMatchObject({ name: "ConversationUnavailable", message: "no_session_path" });
    }
  });

  it("returns nothing for a pane closed while the scroll that picks its screen was read, that read failing", async () => {
    afterTool();
    // the second pane.get is that scroll read, after the status row's own
    const paneGet = (call: number) => {
      if (call !== 2) return;
      forgetPaneTranscriptState("agy-stop");
      throw new Error("pane not found");
    };
    expect(await refused(screen([STOP]), { paneGet })).toMatchObject({ name: "ConversationUnavailable", message: "no_session_id" });
  });

  it("returns nothing for a pane closed during that last store lookup", async () => {
    afterTool();
    const lookup = () => { forgetPaneTranscriptState("agy-stop"); return { root, session: SESSION, path, pid: 2, started: "test" }; };
    expect(await refused(screen([STOP]), { lookup })).toMatchObject({ name: "ConversationUnavailable", message: "no_session_id" });
  });
});
