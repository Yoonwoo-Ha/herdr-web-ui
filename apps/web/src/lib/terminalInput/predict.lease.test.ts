import { afterEach, describe, expect, test } from "bun:test";
import { LEASE_PANE, leaseRig, patchCells, predictHarness, PROMPT, RUN, type PredictHarness } from "./predict.test-support.ts";
import { PROMPT_HOLD_MS } from "./leaseDemand.ts";

let opened: PredictHarness[] = [];
afterEach(() => {
  for (const harness of opened) harness.dispose();
  opened = [];
});

async function harness(): Promise<PredictHarness> {
  const made = await predictHarness();
  opened.push(made);
  return made;
}

/**
 * A bash prompt on a PC that grants the typing lease: "l" asked for it and went unguessed, which gave that line up;
 * the grant came, Enter drew a new prompt on row 1, and "s", the first key there, began the epoch its echo confirmed.
 * The grant was asked for at 0; "s" went at 100 and was echoed at 200.
 */
async function leasedPrompt(ttl = 60_000) {
  const h = await harness();
  const rig = leaseRig(h);
  h.server(PROMPT);
  h.frame();
  h.type("l");
  expect(rig.sent).toEqual([{ type: "lease-request", pane_id: LEASE_PANE, id: expect.any(Number) }]);
  expect(patchCells(h.frame().patch)).toEqual([]);
  h.clock.advance(50);
  rig.grant(1, ttl);
  h.server("l");
  h.type("\r");
  h.clock.advance(50);
  h.server(`${RUN}${PROMPT}`);
  h.frame();
  h.type("s");
  expect(patchCells(h.frame().patch)).toEqual([]);
  h.clock.advance(100);
  h.server("s");
  expect(h.frame().rows[1]).toBe("$ s");
  return { h, rig };
}

describe("the lease is the permission", () => {
  test("the first key at a prompt asks for the lease and is not guessed; the first key sent while it is held begins the epoch", async () => {
    const { h } = await leasedPrompt();
    h.type("x");
    const drawn = h.frame();
    expect([drawn.rows[1], patchCells(drawn.patch)]).toEqual(["$ sx", ["1:3:x"]]);
  });

  test("a key sent before the grant gives its line up: the grant draws nothing on that prompt", async () => {
    const h = await harness();
    const rig = leaseRig(h);
    h.server(PROMPT);
    h.frame();
    h.type("l");
    rig.grant(1);
    for (const key of "ls") {
      h.type(key);
      expect(patchCells(h.frame().patch)).toEqual([]);
      h.clock.advance(100);
      h.server(key);
      expect(patchCells(h.frame().patch)).toEqual([]);
    }
    h.type("x");
    expect(patchCells(h.frame().patch)).toEqual([]);
  });

  test("a lease refused: no key begins an epoch, and nothing is ever drawn", async () => {
    const h = await harness();
    const rig = leaseRig(h);
    h.server(PROMPT);
    for (const key of "abcd") {
      h.type(key);
      rig.receive({ type: "lease-end", pane_id: LEASE_PANE, reason: "refused", id: rig.requested() });
      expect(patchCells(h.frame().patch)).toEqual([]);
      h.clock.advance(100);
      h.server(key);
      expect(patchCells(h.frame().patch)).toEqual([]);
    }
  });

  test("while it is held, another viewer and another client sizing the pane close nothing: the lease supersedes those gates", async () => {
    const { h } = await leasedPrompt();
    h.state.shared = true;
    h.state.typists++;
    h.type("x");
    expect(patchCells(h.frame().patch)).toEqual(["1:3:x"]);
    expect(h.predictor.status()).toBe("active");
  });

  test("input this page sent outside typing (an input row's Enter) ends the line though the lease holds: the PC counts it as the holder's own", async () => {
    const { h } = await leasedPrompt();
    h.type("x");
    expect(patchCells(h.frame().patch)).toEqual(["1:3:x"]);
    h.state.untyped++;
    expect(patchCells(h.frame().patch)).toEqual([]);
    h.type("y");
    expect(patchCells(h.frame().patch)).toEqual([]);
  });

  test("a write the PC never saw that deletes the confirmed `s` right of the cursor (raw Left, then an erase to the end of the line) leaves nothing predicted", async () => {
    const { h } = await leasedPrompt();
    h.type("\x1b[D");
    h.server("\b");
    h.frame();
    h.server("\x1b[K");
    h.frame();
    h.type("x");
    const drawn = h.frame();
    expect([drawn.rows[1], patchCells(drawn.patch), drawn.patch.cursor]).toEqual(["$", [], null]);
  });

  test("the same deletion, the next key typed before any frame showed it: the key's edit never claims the deleted cells", async () => {
    const { h } = await leasedPrompt();
    h.type("\x1b[D");
    h.server("\b");
    h.frame();
    h.server("\x1b[K");
    h.type("x");
    const drawn = h.frame();
    expect([drawn.rows[1], patchCells(drawn.patch), drawn.patch.cursor]).toEqual(["$", [], null]);
  });

  test("confirmed text deleted by a write the PC never saw leaves real blanks: an insert typed before the next frame never takes them for its own", async () => {
    const { h } = await leasedPrompt();
    h.type("t");
    h.frame();
    h.clock.advance(100);
    h.server("t");
    h.frame();
    h.type("\x01");
    h.server("\b\b");
    h.frame();
    h.server("\x1b[K");
    h.type("x");
    const drawn = h.frame();
    expect([drawn.rows[1], patchCells(drawn.patch), drawn.patch.cursor]).toEqual(["$", [], null]);
  });

  test("a write the PC never saw that erases the confirmed part of the line (Backspace over `s`) erases the guesses in the frame that shows it", async () => {
    const { h } = await leasedPrompt();
    h.type("x");
    expect(patchCells(h.frame().patch)).toEqual(["1:3:x"]);
    h.server("\b \b");
    const drawn = h.frame();
    expect([drawn.rows[1], patchCells(drawn.patch), drawn.patch.cursor]).toEqual(["$", [], null]);
  });

  test("a PC that grants no lease (or a forwarder on the way that did not vouch for it) keeps today's gates", async () => {
    const h = await harness();
    h.server(PROMPT);
    h.frame();
    h.type("l");
    h.frame();
    h.clock.advance(100);
    h.server("l");
    h.frame();
    h.type("s");
    expect(patchCells(h.frame().patch)).toEqual(["0:3:s"]);
    h.state.typists++;
    expect(patchCells(h.frame().patch)).toEqual([]);
    h.state.shared = true;
    h.type("x");
    expect([patchCells(h.frame().patch), h.predictor.status()]).toEqual([[], "viewer"]);
  });

  test("an epoch begun under the lease ends once the PC no longer offers it", async () => {
    const { h } = await leasedPrompt();
    h.type("x");
    h.frame();
    h.state.lease = null;
    expect(patchCells(h.frame().patch)).toEqual([]);
  });

  test("the grant's time, counted from its request's send, is checked at each frame: once it ran out the frame erases, with no timer run", async () => {
    const { h, rig } = await leasedPrompt(400);
    // at 200, half the grant went: this key renews, and the renewal goes unanswered
    h.type("x");
    expect(rig.sent.at(-1)).toEqual({ type: "lease-request", pane_id: LEASE_PANE, id: expect.any(Number) });
    expect(rig.requested()).not.toBe(rig.sent.flatMap((frame) => (frame.type === "lease-request" ? [frame.id] : []))[0]);
    expect(patchCells(h.frame().patch)).toEqual(["1:3:x"]);
    h.clock.skip(199);
    expect(patchCells(h.frame().patch)).toEqual(["1:3:x"]);
    h.clock.skip(1);
    const drawn = h.frame();
    expect([drawn.rows[1], patchCells(drawn.patch)]).toEqual(["$ s", []]);
  });
});

describe("the lease follows the pane: a slow echo, a pause, a prompt (step 4)", () => {
  /** grants every request the page sends from now on that the PC has not answered yet, as grant `seq` */
  function answering(rig: ReturnType<typeof leaseRig>, seq: number): () => void {
    const from = rig.sent.length;
    const answered = new Set<number>();
    return () => {
      for (const frame of rig.sent.slice(from)) {
        if (frame.type !== "lease-request" || frame.id === undefined || answered.has(frame.id)) continue;
        answered.add(frame.id);
        rig.receive({ type: "lease-grant", pane_id: LEASE_PANE, seq, ttl_ms: 1_500, id: frame.id });
      }
    };
  }

  const requests = (rig: ReturnType<typeof leaseRig>): number => rig.sent.filter((frame) => frame.type === "lease-request").length;

  /**
   * `leasedPrompt`'s `$ s`, confirmed, run with Enter: `$ ` is a prompt this pane's line editor was seen echoing at. The
   * new prompt's hold then runs out and the lease goes back, so the next prompt drawn asks for it anew, or does not.
   */
  async function recognized() {
    const { h, rig } = await leasedPrompt();
    h.type("\r");
    h.clock.advance(50);
    h.server(`${RUN}${PROMPT}`);
    h.frame();
    h.clock.advance(PROMPT_HOLD_MS);
    expect(rig.sent.at(-1)).toEqual({ type: "lease-release", pane_id: LEASE_PANE, seq: 1 });
    return { h, rig, before: requests(rig) };
  }

  test("an Enter whose echo comes later than the idle window keeps the lease, renewed with no key: the next prompt's first key is guessed", async () => {
    const h = await harness();
    const rig = leaseRig(h);
    h.server(PROMPT);
    h.frame();
    h.type("l");
    h.clock.advance(50);
    rig.grant(1);
    h.server("l");
    h.frame();
    h.type("\r");
    // the grant (asked at 0) lasts to 1500; with the Enter's echo due it is renewed at 750, no key typed
    h.clock.advance(700);
    expect(requests(rig)).toBe(2);
    h.clock.advance(50);
    rig.grant(1);
    // the echo comes 1.2 s after the Enter, past the 1 s idle window
    h.clock.advance(450);
    h.server(`${RUN}${PROMPT}`);
    h.frame();
    expect(rig.sent.some((frame) => frame.type === "lease-release")).toBe(false);
    h.type("s");
    h.frame();
    h.clock.advance(100);
    h.server("s");
    h.frame();
    h.type("x");
    const drawn = h.frame();
    expect([drawn.rows[1], patchCells(drawn.patch)]).toEqual(["$ sx", ["1:3:x"]]);
  });

  test("an Enter typed before the echo of the key ahead of it: that echo proves nothing of the Enter's, and the lease waits for the new line (no prompt drawn first)", async () => {
    const h = await harness();
    const rig = leaseRig(h);
    h.server(PROMPT);
    h.type("l");
    h.clock.advance(50);
    rig.grant(1);
    h.type("\r");
    h.clock.advance(50);
    h.server("l");
    h.frame();
    // 750: the renewal, answered
    h.clock.advance(650);
    rig.grant(1);
    // 1250: the Enter's echo, 1.2 s after it
    h.clock.advance(500);
    h.server(`${RUN}${PROMPT}`);
    h.frame();
    expect(rig.sent.some((frame) => frame.type === "lease-release")).toBe(false);
    h.type("s");
    h.frame();
    h.clock.advance(100);
    h.server("s");
    h.frame();
    h.type("x");
    const drawn = h.frame();
    expect([drawn.rows[1], patchCells(drawn.patch)]).toEqual(["$ sx", ["1:3:x"]]);
  });

  test("a prompt this pane's line editor was seen echoing at asks for the lease when it shows, before any key: the first key after a pause holds it and is guessed", async () => {
    const { h, rig, before } = await recognized();
    const answer = answering(rig, 2);
    h.server(`${RUN}${PROMPT}`);
    h.frame();
    expect(requests(rig)).toBe(before + 1);
    // three seconds without a key, the renewals answered as they go
    for (let waited = 0; waited < 3_000; waited += 50) {
      h.clock.advance(50);
      answer();
    }
    h.type("s");
    h.frame();
    h.clock.advance(100);
    answer();
    h.server("s");
    h.frame();
    h.type("x");
    const drawn = h.frame();
    expect([drawn.rows[3], patchCells(drawn.patch), rig.sent.at(-1)?.type]).toEqual(["$ sx", ["3:3:x"], "lease-request"]);
  });

  test("an unused prompt's hold gives the lease back once PROMPT_HOLD_MS passed", async () => {
    const { h, rig } = await recognized();
    h.server(`${RUN}${PROMPT}`);
    h.frame();
    rig.grant(2, 60_000);
    h.clock.advance(PROMPT_HOLD_MS - 1);
    expect(rig.sent.at(-1)?.type).toBe("lease-request");
    h.clock.advance(1);
    expect(rig.sent.at(-1)).toEqual({ type: "lease-release", pane_id: LEASE_PANE, seq: 2 });
  });

  test("Enter, then a password prompt: the first key used up the prompt's hold, and the masked screen lets the lease go; no renewal leaves", async () => {
    const { h, rig } = await recognized();
    const answer = answering(rig, 2);
    h.server(`${RUN}${PROMPT}`);
    h.frame();
    answer();
    h.type("s");
    h.server("s");
    h.frame();
    h.clock.advance(100);
    h.type("\r");
    h.clock.advance(100);
    h.server(`${RUN}Password: `);
    h.state.closed = true;
    const from = rig.sent.length;
    h.frame();
    for (let waited = 0; waited < 3_000; waited += 50) {
      h.clock.advance(50);
      answer();
    }
    const after = rig.sent.slice(from);
    expect([after.filter((frame) => frame.type === "lease-request"), after.some((frame) => frame.type === "lease-release" && frame.seq === 2)]).toEqual([[], true]);
  });

  test("an IME composition lets the lease granted before it go: until it ends no request leaves, from a timer, a grant or a key", async () => {
    const { h, rig } = await recognized();
    const answer = answering(rig, 2);
    h.server(`${RUN}${PROMPT}`);
    h.frame();
    answer();
    // the grant lasts 1500 ms: its renewal leaves at 750, before the composition, and is answered during it
    h.clock.advance(750);
    expect(rig.sent.at(-1)?.type).toBe("lease-request");
    // compositionstart: the guesses go, and the screen is closed to them while it lasts
    h.state.closed = true;
    h.predictor.drop();
    const from = rig.sent.length;
    answer();
    h.type("\x7f", false);
    for (let waited = 0; waited < 3_000; waited += 50) {
      h.clock.advance(50);
      answer();
      h.frame();
    }
    const during = rig.sent.slice(from);
    h.state.closed = false;
    expect([during.filter((frame) => frame.type === "lease-request"), during.some((frame) => frame.type === "lease-release")]).toEqual([[], true]);
  });

  test("a draw that gives the lease back draws no guess: its release may already be gone, so the frame shows neither the guess nor its cursor (round 3)", async () => {
    const { h, rig } = await leasedPrompt(1_500);
    // 200: x, its echo and the next draw withheld
    h.type("x");
    // 750: the renewal, answered: it lasts to 2250
    h.clock.advance(550);
    rig.grant(1);
    // 1700: the key's want ran out (1.5 s), its keeper not run yet; this draw is x's first
    h.clock.skip(950);
    const drawn = h.frame();
    expect([rig.sent.at(-1), patchCells(drawn.patch), drawn.patch.cursor]).toEqual([{ type: "lease-release", pane_id: LEASE_PANE, seq: 1 }, [], null]);
  });

  test("Up before the prompt's grant uses its hold: the lease goes once Up's echo could no longer come, not after PROMPT_HOLD_MS", async () => {
    const { h, rig } = await recognized();
    const answer = answering(rig, 2);
    h.server(`${RUN}${PROMPT}`);
    h.frame();
    h.type("\x1b[A", false);
    h.clock.advance(50);
    answer();
    h.server("ls -la");
    h.frame();
    // the renewal leaves at 750 and is answered: only the wait for Up's echo keeps the lease, to 1500
    h.clock.advance(750);
    answer();
    h.clock.advance(699);
    expect(rig.sent.some((frame) => frame.type === "lease-release" && frame.seq === 2)).toBe(false);
    h.clock.advance(1);
    expect(rig.sent.at(-1)).toEqual({ type: "lease-release", pane_id: LEASE_PANE, seq: 2 });
  });

  test("a key typed at a known prompt before any draw of it uses its hold: the first draw puts none back, and the lease goes a second after the key's echo", async () => {
    const { h, rig } = await leasedPrompt();
    h.type("\r");
    h.clock.advance(50);
    h.server(`${RUN}${PROMPT}`);
    h.type("x");
    h.frame();
    h.clock.advance(100);
    h.server("x");
    h.frame();
    h.clock.advance(999);
    expect(rig.sent.some((frame) => frame.type === "lease-release")).toBe(false);
    h.clock.advance(1);
    expect(rig.sent.at(-1)).toEqual({ type: "lease-release", pane_id: LEASE_PANE, seq: 1 });
  });

  test("a new prompt start retires the hold of the one before it, even when the new one does not qualify (bracketed paste on, `pass> `)", async () => {
    const { h, rig } = await recognized();
    const answer = answering(rig, 2);
    h.server(`${RUN}${PROMPT}`);
    h.frame();
    answer();
    const from = rig.sent.length;
    h.server(`${RUN}\x1b[?2004hpass> `);
    h.frame();
    for (let waited = 0; waited < 3_000; waited += 50) {
      h.clock.advance(50);
      answer();
    }
    const after = rig.sent.slice(from);
    expect([after.filter((frame) => frame.type === "lease-request"), after.some((frame) => frame.type === "lease-release" && frame.seq === 2)]).toEqual([[], true]);
  });

  test("a composition that starts and ends between two looks of the lease still retires the prompt's hold", async () => {
    const { h, rig } = await recognized();
    const answer = answering(rig, 2);
    h.server(`${RUN}${PROMPT}`);
    h.frame();
    answer();
    // compositionstart drops the guesses before the composition flag is set; the composition ends before any timer runs
    h.predictor.drop();
    h.state.closed = true;
    h.state.closed = false;
    const from = rig.sent.length;
    for (let waited = 0; waited < 3_000; waited += 50) {
      h.clock.advance(50);
      answer();
    }
    const after = rig.sent.slice(from);
    expect([after.filter((frame) => frame.type === "lease-request"), after.some((frame) => frame.type === "lease-release" && frame.seq === 2)]).toEqual([[], true]);
  });

  test("an Enter typed before the first grant is the write the lease waits on: its echo 1.2 s later finds the lease still held (no prompt drawn first)", async () => {
    const h = await harness();
    const rig = leaseRig(h);
    h.server(PROMPT);
    h.type("l");
    h.clock.advance(400);
    h.type("\r");
    h.clock.advance(20);
    h.server("l");
    h.frame();
    // 450: the grant, asked at 0; its renewal leaves at 1500 - max(750, 2 * 450) = 600 and is answered at 750
    h.clock.advance(30);
    rig.grant(1);
    h.clock.advance(300);
    rig.grant(1);
    // 1600: the Enter's echo, 1.2 s after it
    h.clock.advance(850);
    h.server(`${RUN}${PROMPT}`);
    h.frame();
    expect(rig.sent.some((frame) => frame.type === "lease-release")).toBe(false);
    h.type("s");
    h.frame();
    h.clock.advance(100);
    h.server("s");
    h.frame();
    h.type("x");
    const drawn = h.frame();
    expect([drawn.rows[1], patchCells(drawn.patch)]).toEqual(["$ sx", ["1:3:x"]]);
  });

  test("an Enter typed after the previous Enter's answer arrived, but before it was parsed: that answer is not this Enter's echo", async () => {
    const h = await harness();
    const rig = leaseRig(h);
    h.server(PROMPT);
    h.type("l");
    h.clock.advance(50);
    rig.grant(1);
    h.type("\r");
    // 100: the first Enter's answer arrives, not parsed
    h.clock.advance(50);
    h.arrive(`l${RUN}${PROMPT}`);
    // 110: the second Enter; 120: the answer parsed and drawn
    h.clock.advance(10);
    h.type("\r");
    h.clock.advance(10);
    h.parse();
    h.frame();
    // 750: the renewal, answered
    h.clock.advance(630);
    rig.grant(1);
    // 1310: the second Enter's answer
    h.clock.advance(560);
    expect(rig.sent.some((frame) => frame.type === "lease-release")).toBe(false);
    h.server(`${RUN}${PROMPT}`);
    h.frame();
    expect(h.state.lease!.held()).toBe(true);
  });

  /** `l` at 0, the grant at 50, Enter at 50 and again at 110; the first Enter's answer arrives at 120, after the second
   *  key, and is drawn; the renewal is answered at 750 */
  async function twoEnters() {
    const h = await harness();
    const rig = leaseRig(h);
    h.server(PROMPT);
    h.type("l");
    h.clock.advance(50);
    rig.grant(1);
    h.type("\r");
    h.clock.advance(60);
    h.type("\r");
    h.clock.advance(10);
    h.server(`l${RUN}${PROMPT}`);
    h.frame();
    h.clock.advance(630);
    rig.grant(1);
    return { h, rig, released: () => rig.sent.some((frame) => frame.type === "lease-release") };
  }

  test("two Enters in flight: the first one's prompt, received after the second key, is not the second's echo, and the lease waits for the second (round 4)", async () => {
    const { h, released } = await twoEnters();
    // 1120: a second after the first answer
    h.clock.advance(370);
    expect(released()).toBe(false);
    // 1310: the second answer, 1.2 s after its key
    h.clock.advance(190);
    h.server(`${RUN}${PROMPT}`);
    h.frame();
    expect([released(), h.state.lease!.held()]).toEqual([false, true]);
  });

  test("two Enters in flight whose second answer never comes: the lease goes back at the second Enter's bound, 1.5 s after it (round 4)", async () => {
    const { h, rig, released } = await twoEnters();
    h.clock.advance(859);
    expect(released()).toBe(false);
    h.clock.advance(1);
    expect(rig.sent.at(-1)).toEqual({ type: "lease-release", pane_id: LEASE_PANE, seq: 1 });
  });

  test("Enter typed while guessing is suspended still counts as the write the lease waits on: no guess on the contradicted line, and the lease is held until its slow prompt (round 4)", async () => {
    const { h, rig } = await leasedPrompt(1_500);
    // 300: a direct Left over `s` suspends guessing on this line
    h.clock.advance(100);
    h.server("\b");
    expect(patchCells(h.frame().patch)).toEqual([]);
    // 400: Enter on that line
    h.clock.advance(100);
    h.type("\r");
    const drawn = h.frame();
    expect([patchCells(drawn.patch), drawn.patch.cursor]).toEqual([[], null]);
    // 750: the renewal, answered; 1600: the prompt, 1.2 s after the Enter
    h.clock.advance(350);
    rig.grant(1);
    h.clock.advance(850);
    expect(rig.sent.some((frame) => frame.type === "lease-release")).toBe(false);
    h.server(`${RUN}${PROMPT}`);
    h.frame();
    expect(h.state.lease!.held()).toBe(true);
  });

  // a prompt is judged once, when it first shows: one that did not qualify then never asks later
  for (const [name, show, restore] of [
    ["output that draws no prompt", (h) => h.server("$ "), null],
    ["a prompt in a replay", (h) => h.replay(`${RUN}${PROMPT}`), null],
    ["a prompt that arrived and is not parsed yet", (h) => h.arrive(`${RUN}${PROMPT}`), null],
    ["a prompt on the alternate screen", (h) => h.server(`\x1b[?1049h${PROMPT}`), null],
    ["a prompt the line editor was never seen echoing at (bracketed paste on alone)", (h) => h.server(`${RUN}\x1b[?2004hpass> `), null],
    ["a prompt in a view scrolled back", (h) => { h.state.scrolledBack = true; h.server(`${RUN}${PROMPT}`); }, (h) => { h.state.scrolledBack = false; }],
    ["a prompt in a terminal without the keyboard's focus", (h) => { h.state.focused = false; h.server(`${RUN}${PROMPT}`); }, (h) => { h.state.focused = true; }],
    ["a prompt while a masked prompt or an IME composition closes the screen to guesses", (h) => { h.state.closed = true; h.server(`${RUN}${PROMPT}`); }, (h) => { h.state.closed = false; }],
    ["a prompt with prediction off", (h) => { h.state.mode = "off"; h.server(`${RUN}${PROMPT}`); }, (h) => { h.state.mode = "always"; }],
  ] as const satisfies readonly (readonly [string, (h: PredictHarness) => void, ((h: PredictHarness) => void) | null])[]) {
    test(`no lease is asked for at ${name}, in its first frame or a later one`, async () => {
      const { h, rig, before } = await recognized();
      show(h);
      h.frame();
      expect(requests(rig)).toBe(before);
      restore?.(h);
      h.frame();
      expect(requests(rig)).toBe(before);
    });
  }
});

describe("what the screen cannot show at the key (M3)", () => {
  test("output that arrived before a key and is not parsed yet (a write the PC never saw typed the same `x`) ends the key's line: nothing predicted is drawn once it is parsed", async () => {
    const { h } = await leasedPrompt();
    h.arrive("x");
    h.type("x");
    h.clock.advance(100);
    h.arrive("x");
    h.parse();
    const drawn = h.frame();
    expect([drawn.rows[1], patchCells(drawn.patch), drawn.patch.cursor]).toEqual(["$ sxx", [], null]);
  });

  test("a write the PC never saw that moves the settled cursor (a direct Left over `s`) ends the line in the frame that shows it: the next key draws nothing", async () => {
    const { h } = await leasedPrompt();
    h.server("\b");
    h.frame();
    h.type("x");
    const drawn = h.frame();
    expect([drawn.rows[1], patchCells(drawn.patch), drawn.patch.cursor]).toEqual(["$ s", [], null]);
  });

  test("the same move with no frame before the next key: the key's edit is refused", async () => {
    const { h } = await leasedPrompt();
    h.server("\b");
    h.type("x");
    const drawn = h.frame();
    expect([drawn.rows[1], patchCells(drawn.patch), drawn.patch.cursor]).toEqual(["$ s", [], null]);
  });
});

describe("revoke", () => {
  test("the frame after it draws no guess, and the ack leaves only once that frame is painted", async () => {
    const { h, rig } = await leasedPrompt();
    h.type("x");
    expect(patchCells(h.frame().patch)).toEqual(["1:3:x"]);
    const asked = h.state.frames;
    rig.receive({ type: "lease-revoke", pane_id: LEASE_PANE, seq: 1 });
    expect(h.state.frames).toBe(asked + 1);
    const acks = () => rig.sent.filter((frame) => frame.type === "lease-ack");
    expect(patchCells(h.predictor.frame())).toEqual([]);
    expect(acks()).toEqual([]);
    h.predictor.painted();
    expect(acks()).toEqual([{ type: "lease-ack", pane_id: LEASE_PANE, seq: 1 }]);
    // guessing stays off: a key now asks for the lease anew and draws nothing
    h.type("y");
    expect(patchCells(h.frame().patch)).toEqual([]);
  });

  test("with nothing drawn, the ack leaves at once", async () => {
    const h = await harness();
    const rig = leaseRig(h);
    h.server(PROMPT);
    h.frame();
    h.type("l");
    rig.grant(3);
    h.type("s");
    h.frame();
    rig.receive({ type: "lease-revoke", pane_id: LEASE_PANE, seq: 3 });
    expect(rig.sent.at(-1)).toEqual({ type: "lease-ack", pane_id: LEASE_PANE, seq: 3 });
  });
});

describe("suspension", () => {
  test("a page hidden erases in the next frame, gives the lease back after it, and the line draws nothing more until a new prompt", async () => {
    const { h, rig } = await leasedPrompt();
    h.type("x");
    h.frame();
    rig.page.hide();
    expect(patchCells(h.frame().patch)).toEqual([]);
    expect(rig.sent.at(-1)).toEqual({ type: "lease-release", pane_id: LEASE_PANE, seq: 1 });
    h.clock.advance(100);
    h.server("x");
    h.frame();
    h.type("y");
    rig.grant(2);
    h.type("z");
    expect(patchCells(h.frame().patch)).toEqual([]);
  });
});
