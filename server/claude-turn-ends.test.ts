import { describe, expect, it } from "bun:test";
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withTempDir } from "../shared/fs-test-helpers.ts";
import { ClaudeTurnEnds } from "./claude-turn-ends.ts";

const line = (entry: object): string => `${JSON.stringify(entry)}\n`;
const prompt = (text: string, at: number) => line({ type: "user", origin: { kind: "human" }, timestamp: new Date(at).toISOString(), message: { role: "user", content: text } });
const answer = (text: string, at: number) => line({ type: "assistant", timestamp: new Date(at).toISOString(), message: { role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text }] } });
const apiError = (at: number) => line({ type: "assistant", isApiErrorMessage: true, timestamp: new Date(at).toISOString(), message: { role: "assistant", content: [{ type: "text", text: "API Error: 429" }] } });

const meta = (at: number) => line({ type: "user", isMeta: true, timestamp: new Date(at).toISOString(), message: { role: "user", content: "note" } });

const T = Date.parse("2026-12-05T10:00:00.000Z");

/** One pane, "p", whose session is `id`'s transcript in `dir` once `live` says so. */
function ends(dir: string, id = "s1") {
  const state = { now: T, live: true, id, wrapped: false };
  const path = () => join(dir, `${state.id}.jsonl`);
  const turnEnds = new ClaudeTurnEnds({
    session: () => ({ path: path(), live: state.live }),
    sessionId: () => state.id,
    wrapped: () => state.wrapped,
    now: () => state.now,
  });
  return { turnEnds, state, path };
}

describe("how a Claude pane's turn ended", () => {
  it("reads the turn's part of the transcript, from where it began, and nothing again until it grows", async () => withTempDir("claude-turn-ends-", async (dir) => {
    const { turnEnds, path } = ends(dir);
    writeFileSync(path(), `${prompt("before", T - 60_000)}${apiError(T - 59_000)}`);
    expect(turnEnds.rest("p")).toBeNull();
    turnEnds.began("p");
    expect([turnEnds.open("p"), turnEnds.rest("p")]).toEqual([true, null]);
    // an entry that tells nothing: the failure before the turn began is not read as this turn's
    appendFileSync(path(), meta(T));
    expect(turnEnds.rest("p")).toBeNull();
    appendFileSync(path(), `${prompt("now", T)}${answer("Done", T + 1000)}`);
    expect(turnEnds.rest("p")).toBe("answered");
    expect(turnEnds.rest("p")).toBeNull();
    // the turn is read from its beginning each time, so an entry that tells nothing leaves its end as it was
    appendFileSync(path(), meta(T + 1500));
    expect(turnEnds.rest("p")).toBe("answered");
    appendFileSync(path(), `${prompt("again", T + 2000)}${apiError(T + 3000)}`);
    expect(turnEnds.rest("p")).toBe("failed");
    turnEnds.settled("p");
    expect(turnEnds.open("p")).toBe(false);
  }));

  it("reads nothing where another agent runs its Claude in the pane", async () => withTempDir("claude-turn-ends-", async (dir) => {
    const { turnEnds, state, path } = ends(dir);
    writeFileSync(path(), "");
    turnEnds.began("p");
    appendFileSync(path(), `${prompt("now", T)}${apiError(T + 1000)}`);
    state.wrapped = true;
    expect(turnEnds.rest("p")).toBeNull();
    state.wrapped = false;
    expect(turnEnds.rest("p")).toBe("failed");
  }));

  it("takes a transcript found after the turn began for that turn's only when it began for it", async () => withTempDir("claude-turn-ends-", async (dir) => {
    const { turnEnds, state, path } = ends(dir);
    // no live session as herdr reads the pane at work: the turn is marked by its time
    state.live = false;
    turnEnds.began("p");
    state.live = true;
    // a transcript that began long before the turn is another's
    writeFileSync(path(), `${prompt("old", T - 60_000)}${apiError(T - 59_000)}`);
    expect(turnEnds.rest("p")).toBeNull();
    // the session's own, begun within the slack before the working event
    state.id = "s2";
    writeFileSync(path(), `${prompt("now", T - 2000)}${apiError(T + 1000)}`);
    expect(turnEnds.rest("p")).toBe("failed");
  }));

  it("takes no transcript begun before the pane last rested for the turn after that rest", async () => withTempDir("claude-turn-ends-", async (dir) => {
    const { turnEnds, state, path } = ends(dir);
    state.live = false;
    state.now = T - 1000;
    turnEnds.rested("p");
    state.now = T;
    turnEnds.began("p");
    state.live = true;
    writeFileSync(path(), `${prompt("earlier", T - 2000)}${apiError(T - 1500)}`);
    expect(turnEnds.rest("p")).toBeNull();
  }));

  it("forgets a pane with no Claude's turn, and carries a turn to the pane's new ID", async () => withTempDir("claude-turn-ends-", async (dir) => {
    const { turnEnds, path } = ends(dir);
    writeFileSync(path(), "");
    turnEnds.began("p");
    turnEnds.moved("p", "q");
    appendFileSync(path(), `${prompt("now", T)}${answer("Done", T + 1000)}`);
    expect([turnEnds.open("p"), turnEnds.open("q"), turnEnds.rest("p"), turnEnds.rest("q")]).toEqual([false, true, null, "answered"]);
    turnEnds.forget("q");
    expect(turnEnds.open("q")).toBe(false);
  }));

  it("carries the pane's last rest to its new ID, and forgets it with the pane's turn", async () => withTempDir("claude-turn-ends-", async (dir) => {
    const { turnEnds, state, path } = ends(dir);
    const earlier = `${prompt("earlier", T - 2000)}${apiError(T - 1500)}`;
    state.live = false;
    state.now = T - 1000;
    turnEnds.rested("p");
    turnEnds.moved("p", "q");
    state.now = T;
    turnEnds.began("q");
    state.live = true;
    writeFileSync(path(), earlier);
    // begun before the rest that went with the pane: not this turn's
    expect(turnEnds.rest("q")).toBeNull();
    // with the rest forgotten, the same transcript is within the slack before the turn began
    turnEnds.forget("q");
    state.live = false;
    turnEnds.began("q");
    state.live = true;
    expect(turnEnds.rest("q")).toBe("failed");
  }));
});
