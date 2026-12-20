import { afterEach, describe, expect, it } from "bun:test";
import { appendFileSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { captureCodexDelivery, codexTuiDelivered, type CodexDeliveryAnchor } from "./codex-delivery.ts";
import { interruptCodexSteering, type CodexSteeringContext } from "./codex-steering.ts";
import { codexSteerOutcome, codexSteerReceived } from "../../core/pending-dispatch.ts";
import type { PendingIdentity } from "../../panes/pending-input.ts";

const SESSION = "01a293f7-0238-7a12-9536-5df505a9f3fd";
const ENTER = Date.parse("2026-12-20T15:00:00.000Z");
const stamp = (ms: number) => new Date(ms).toISOString();
const line = (entry: unknown) => `${JSON.stringify(entry)}\n`;
const user = (text: string, at: number | null = ENTER + 200) =>
  line({ ...(at === null ? {} : { timestamp: stamp(at) }), type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text }] } });
const said = (text: string) => line({ timestamp: stamp(ENTER - 5000), type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text }] } });
const tokens = line({ timestamp: stamp(ENTER + 100), type: "event_msg", payload: { type: "token_count", info: null } });

let root = "";
afterEach(() => { if (root) rmSync(root, { recursive: true, force: true }); root = ""; });
const rollout = (body = "") => {
  root = mkdtempSync(join(tmpdir(), "codex-tui-receipt-"));
  const path = join(root, "rollout.jsonl");
  writeFileSync(path, line({ type: "session_meta", payload: { id: SESSION } }) + said("working") + body);
  return path;
};

describe("local: a Send now's receipt in a Codex TUI's own record (codexTuiDelivered)", () => {
  it("is delivered by the one user message saying the text, written past the anchor and stamped from the Enter", async () => {
    const path = rollout();
    const anchor = (await captureCodexDelivery(path))!;
    expect(await codexTuiDelivered(anchor, "steer now", ENTER)).toBe(false);
    appendFileSync(path, tokens + user("steer now") + tokens);
    expect(await codexTuiDelivered(anchor, "steer now", ENTER)).toBe(true);
  });

  it("takes no earlier message with the same words, another text, or two user messages", async () => {
    const path = rollout(user("steer now", ENTER - 3000));
    const anchor = (await captureCodexDelivery(path))!;
    expect(await codexTuiDelivered(anchor, "steer now", ENTER), "only before the anchor").toBe(false);
    appendFileSync(path, user("steer now please"));
    expect(await codexTuiDelivered(anchor, "steer now", ENTER), "another text").toBe(false);
    appendFileSync(path, user("steer now"));
    expect(await codexTuiDelivered(anchor, "steer now", ENTER), "two user messages: whose is not told").toBe(false);
  });

  it("holds back on a stamp before the Enter, no stamp, or an unfinished last line", async () => {
    let path = rollout(); let anchor = (await captureCodexDelivery(path))!;
    appendFileSync(path, user("steer now", ENTER - 1));
    expect(await codexTuiDelivered(anchor, "steer now", ENTER), "an earlier send written late").toBe(false);

    path = rollout(); anchor = (await captureCodexDelivery(path))!;
    appendFileSync(path, user("steer now", null));
    expect(await codexTuiDelivered(anchor, "steer now", ENTER), "no stamp").toBe(false);

    path = rollout(); anchor = (await captureCodexDelivery(path))!;
    appendFileSync(path, user("steer now") + user("more").slice(0, 30));
    expect(await codexTuiDelivered(anchor, "steer now", ENTER), "a last line still being written").toBe(false);
  });

  it("takes nothing from a file written over, replaced, or of another session", async () => {
    let path = rollout();
    let anchor = (await captureCodexDelivery(path))!;
    writeFileSync(path, readFileSync(path, "utf8").replace("working", "WORKING") + user("steer now"));
    expect(await codexTuiDelivered(anchor, "steer now", ENTER), "its old end written over").toBe(false);

    path = rollout(); anchor = (await captureCodexDelivery(path))!;
    const other = join(root, "other.jsonl");
    writeFileSync(other, readFileSync(path, "utf8") + user("steer now"));
    renameSync(other, path);
    expect(await codexTuiDelivered(anchor, "steer now", ENTER), "another file under its name").toBe(false);

    path = rollout(); anchor = (await captureCodexDelivery(path))!;
    appendFileSync(path, user("steer now"));
    expect(await codexTuiDelivered({ ...anchor, session: "another" }, "steer now", ENTER), "another session").toBe(false);
  });
});

describe("local: a Send now counted delivered only for the Codex and rollout that were in front (codexSteerReceived)", () => {
  const before = { agent: "codex", processPid: 41, processBirth: 1000 } as PendingIdentity;
  const delivered = async () => {
    const path = rollout();
    const anchor = (await captureCodexDelivery(path))!;
    appendFileSync(path, user("steer now"));
    return anchor;
  };

  it("is delivered once the record shows it, the same process and rollout are in front, and the send is still allowed", async () => {
    const anchor = await delivered();
    const same = async () => before, bound = async () => anchor;
    expect(await codexSteerReceived(anchor, "steer now", ENTER, before, same, bound, () => true, 0)).toBe(true);
    expect(await codexSteerReceived(anchor, "steer now", ENTER, before, async () => ({ ...before, processPid: 42 }), bound, () => true, 0), "another Codex").toBe(false);
    expect(await codexSteerReceived(anchor, "steer now", ENTER, before, async () => ({ ...before, processBirth: 2000 }), bound, () => true, 0), "a pid reused").toBe(false);
    expect(await codexSteerReceived(anchor, "steer now", ENTER, before, async () => { throw new Error("pane changed"); }, bound, () => true, 0), "pane unread").toBe(false);
    expect(await codexSteerReceived(anchor, "steer now", ENTER, before, same, async () => ({ ...anchor, session: "another" }), () => true, 0), "another thread now").toBe(false);
    expect(await codexSteerReceived(anchor, "steer now", ENTER, before, same, async () => ({ ...anchor, path: `${anchor.path}.2` }), () => true, 0), "another rollout now").toBe(false);
    expect(await codexSteerReceived(anchor, "steer now", ENTER, before, same, async () => null, () => true, 0), "no rollout now").toBe(false);
    let asks = 0;
    expect(await codexSteerReceived(anchor, "steer now", ENTER, before, same, bound, () => ++asks === 1, 0), "no longer allowed at the end").toBe(false);
  });

  it("stays unconfirmed when no receipt comes in time", async () => {
    const path = rollout();
    const anchor = (await captureCodexDelivery(path))!;
    expect(await codexSteerReceived(anchor, "steer now", ENTER, before, async () => before, async () => anchor, () => true, 300)).toBe(false);
  });
});

describe("local: a Send now's outcome where the dispatch reads it (codexSteerOutcome over interruptCodexSteering)", () => {
  const hint = "Messages to be submitted after next tool call (press esc to interrupt and send immediately)";
  const atWork = "• Working (2s • esc to interrupt)\n› Ask Codex to do anything\n";
  const panel = `• Working (2s • esc to interrupt)\n• ${hint}\n  ↳ steer now\n› Ask Codex to do anything\n`;
  const submitted: CodexSteeringContext = { agent: "codex", working: true, screen: "• Working (2s • esc to interrupt)\n› steer now\n" };
  const anchor = { path: "/r", file: "1:2", session: SESSION, size: 10, tail: "t" } as CodexDeliveryAnchor;
  const steer = (screens: CodexSteeringContext[], pressed: string[]) => {
    let t = 0, at = 0;
    return interruptCodexSteering(true, "steer now", submitted, {
      read: async () => screens[Math.min(at++, screens.length - 1)]!,
      press: async (key) => { pressed.push(key); },
      restarting: () => {},
      now: () => (t += 100),
      wait: async () => {},
    });
  };

  it("delivered when no steering row came (Codex took it straight in) and its receipt holds; the fault stands without one", async () => {
    const pressed: string[] = [];
    const asked: CodexDeliveryAnchor[] = [];
    expect(await codexSteerOutcome(steer([{ ...submitted, screen: atWork }], pressed), anchor, async (a) => { asked.push(a); return true; })).toBe("delivered");
    expect(asked).toEqual([anchor]);
    expect(pressed).toEqual([]);
    await expect(codexSteerOutcome(steer([{ ...submitted, screen: atWork }], pressed), anchor, async () => false)).rejects.toThrow("Immediate delivery was not confirmed");
    await expect(codexSteerOutcome(steer([{ ...submitted, screen: atWork }], pressed), null, async () => true)).rejects.toThrow("Immediate delivery was not confirmed");
  });

  it("never passes a changed target or a pane that held the words before Enter, receipt or not", async () => {
    let asked = 0;
    await expect(codexSteerOutcome(steer([{ ...submitted, agent: "claude" }], []), anchor, async () => { asked += 1; return true; })).rejects.toThrow();
    const held = { ...submitted, screen: panel.replace("› Ask Codex to do anything", "› steer now") };
    await expect(codexSteerOutcome(interruptCodexSteering(true, "steer now", held, {
      read: async () => submitted, press: async () => {}, restarting: () => {}, now: () => 0, wait: async () => {},
    }), anchor, async () => { asked += 1; return true; })).rejects.toThrow();
    expect(asked).toBe(0);
  });

  it("an Escape pressed on the steering row is unconfirmed, delivered once its receipt holds", async () => {
    const pressed: string[] = [];
    expect(await codexSteerOutcome(steer([{ ...submitted, screen: panel }], pressed), anchor, async () => false)).toBe("unconfirmed");
    expect(await codexSteerOutcome(steer([{ ...submitted, screen: panel }], pressed), anchor, async () => true)).toBe("delivered");
    expect(pressed).toEqual(["Escape", "Escape"]);
  });
});
