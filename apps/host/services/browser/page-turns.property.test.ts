import { afterEach, beforeEach, expect, it, jest } from "bun:test";
import { type AgentAction, CONTROL_WAIT_MS, PERSON_HOLD_MS, PERSON_LOOK_MS, PERSON_WRITE_MS } from "../../../../packages/protocol/browser-control.ts";
import { withTempDir } from "../../../../packages/protocol/fs-test-helpers.ts";
import { fc } from "../../../../packages/protocol/property.test-helpers.ts";
import type { Deed } from "../../../../packages/api/browser.ts";
import { BrowserControls } from "./browser-control.ts";
import { type BrowserPanelRefused, BrowserPanels } from "./browser-panels.ts";
import { nextPages } from "./next-pages.ts";
import { fakePage } from "./page-wire.test-helpers.ts";
import { pane, pc } from "./roster.test-helpers.ts";

const SITE = "https://example.com/", mouse = { type: "pointer", x: 0.5, y: 0.5, button: 0, buttons: 0, clicks: 1 } as const;
/** What a person does there, as their window says it, and for how long nobody else has the page after it. */
const DEEDS = {
  press: [[{ ...mouse, do: "down", buttons: 1 }, { ...mouse, do: "up" }], PERSON_HOLD_MS], write: [[{ type: "text", text: "Kim" }], PERSON_WRITE_MS], back: [[{ type: "back" }], PERSON_HOLD_MS], turn: [[{ type: "wheel", x: 0.5, y: 0.5, across: 0, down: 120 }], PERSON_LOOK_MS],
} as const satisfies Record<string, readonly [readonly Deed[], number]>;
type Step = { person: keyof typeof DEEDS } | { passes: number } | { agent: "read" | "click" } | "says" | "hands over";
const steps = fc.array(fc.oneof(
  { weight: 4, arbitrary: fc.record({ person: fc.constantFrom(...Object.keys(DEEDS) as (keyof typeof DEEDS)[]) }) }, { weight: 4, arbitrary: fc.record({ passes: fc.constantFrom(500, 2_999, PERSON_LOOK_MS, 9_999, PERSON_HOLD_MS, PERSON_WRITE_MS, 30_000) }) },
  { weight: 5, arbitrary: fc.record({ agent: fc.constantFrom("read" as const, "click" as const) }) }, { weight: 1, arbitrary: fc.constant("says" as const) }, { weight: 1, arbitrary: fc.constant("hands over" as const) },
), { minLength: 1, maxLength: 14 });

beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { jest.useRealTimers(); });
const settle = async (): Promise<void> => { for (let turn = 0; turn < 60; turn++) await Promise.resolve(); };

it("gives a page to whoever does something there, without a word from anybody: a person at once and always, and its agent as soon as they have left it alone, never before, and never what it did not know of (#9008)", async () => {
  await fc.assert(fc.asyncProperty(steps, async (all: readonly Step[]) => withTempDir("ovis-turns-", async (dir) => {
    let clock = 1_000;
    const machines = [pc([{ ...pane("w1:p1", "w1:t1", "term-a"), agent: "claude", agent_status: "working" }])], panels = new BrowserPanels({ stateDir: dir, machines: () => machines });
    /** All that the page got, and how much of it a person has done. */
    const got: string[] = [];
    let theirs = 0;
    const openPage = async () => fakePage(SITE, () => undefined, {
      input: async ([call]) => { got.push(call![0]); }, go: async (to) => { got.push(typeof to === "string" ? to : to.url); },
      evaluate: async (script) => JSON.stringify(script).includes("scrollIntoView") ? { x: 40, y: 60, name: "Go" } : { url: SITE, title: "App", text: "", cut: false, elements: [] },
    });
    const controls = new BrowserControls({ panels, machines: () => machines, openPage, now: () => clock, comesMs: 0 }), pages = nextPages(controls);
    try {
      const { id } = await panels.open({ machineId: "local", paneId: "w1:p1", url: SITE }), { key } = await controls.start(id, "w1:p1");
      /** Until when they have it by what they did last, Infinity while its agent waits for their word, and whether they have given that since. Then, whether it has looked at what they did. */
      let until = 0, told = false, knows = true;
      const has = (): boolean => clock < until, passes = async (ms: number): Promise<void> => { clock += ms; jest.advanceTimersByTime(ms); await settle(); };
      const act = (action: AgentAction) => { const call: { said?: string } = {}; void controls.act(id, key, action).then(({ kind }) => { call.said = kind; }, (error: BrowserPanelRefused) => { call.said = error.code ?? error.message; }); return call; };
      for (const step of all) {
        const before = got.length;
        if (typeof step === "object" && "passes" in step) await passes(step.passes);
        else if (typeof step === "object" && "person" in step) {
          const [deeds, ms] = DEEDS[step.person];
          for (const deed of deeds) await pages.does("w1:p1", deed, pages);
          // whoever had it, it comes there, and nobody had to ask for it
          expect([step, got.length - before]).toEqual([step, deeds.length]);
          theirs += deeds.length;
          expect([step, pages.of("w1:p1")!.page.taken]).toEqual([step, true]);
          until = until === Infinity ? Infinity : step.person === "turn" ? Math.max(until, clock + ms) : clock + ms;
          if (step.person !== "turn") [knows, told] = [false, false];
        } else if (step === "says") {
          controls.spoke("w1:p1");
          if (until === Infinity) told = true; else until = 0;
        } else if (step === "hands over") {
          const handed = await controls.handOver(id, key, "Sign in, please").then(() => true, () => false);
          // one that it handed over already waits for their word
          expect([step, handed]).toEqual([step, until !== Infinity || told]);
          if (handed) [until, told] = [Infinity, false];
        } else if (step.agent === "click") {
          const call = act({ kind: "click", selector: "#go" });
          await settle();
          if (told) [until, told] = [0, false];
          const said = has() ? "browser_control_paused" : knows ? "done" : "browser_page_used";
          expect([step, call.said, got.length > before]).toEqual([step, said, said === "done"]);
          if (said === "browser_page_used") knows = true;
        } else {
          const call = act({ kind: "read" });
          await settle();
          if (told) [until, told] = [0, false];
          if (until === Infinity) expect([step, call.said]).toEqual([step, "browser_control_paused"]);
          else {
            // nothing of it is told while they use it, and all of it once they do not
            const left = Math.max(0, until - clock);
            if (left > 0) {
              await passes(left - 1);
              expect([step, call.said, pages.of("w1:p1")!.page.waits]).toEqual([step, undefined, true]);
              await passes(51);
            }
            expect([step, left < CONTROL_WAIT_MS, call.said]).toEqual([step, true, "read"]);
            knows = true;
          }
        }
        expect([step, controls.heldByPerson(id)]).toEqual([step, has()]);
      }
      // none of what they did there was lost, whatever went on
      expect(got.length).toBeGreaterThanOrEqual(theirs);
    } finally { controls.stop(); }
  })), { numRuns: 150, examples: [
    // the press that used to lead to a button, and the word to the agent that used to find the page closed to it
    [[{ agent: "read" }, { person: "press" }, { passes: PERSON_HOLD_MS }, { agent: "read" }, { agent: "click" }]], [["hands over", { person: "write" }, { agent: "read" }, "says", { agent: "read" }]],
    [[{ person: "press" }, "says", { agent: "click" }, { agent: "click" }]], [["hands over", "says", { person: "press" }, { agent: "read" }, { passes: 30_000 }, { agent: "read" }]],
  ] });
}, 60_000);
