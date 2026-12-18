import { describe, expect, it } from "bun:test";
import { codexHold, type HoldDeps, noteCodexConversation, passingState } from "./codex-hold.ts";

const A = "01a283ee-8c71-7d82-b618-416e84f70bab";
const B = "01a28483-c6d8-7950-89d0-8f6a6b31fce2";
const STATUS = (id: string | null) => `  GPT-6.3-Astra medium · ${id === null ? "" : `${id} · `}Context 96% left\n  ← for agents · ? for shortcuts\n`;
const idle = (id: string | null = A) => `• An answer.\n\n› Ask Codex to do anything\n\n${STATUS(id)}`;
// Codex 0.178 with a draft: no blank row under the editor, its status line, then "tab to queue message"
const draft = (id: string | null = A, text = "hello there") => `• An answer.\n\n› ${text}\n  GPT-6.3-Astra medium · ${id === null ? "" : `${id} · `}Context 96% left\n  tab to queue message\n`;
const working = (id: string | null = A) => `• Writing.\n\n• Working (12s • esc to interrupt)\n\n› Ask Codex to do anything\n\n${STATUS(id)}`;
const menu = `• Queued follow-up inputs\n  Which cup?\n  › 1. mug\n    2. glass\n    3. Other\n  enter submit   ^] skip   shift+→ main prompt\n`;

function pane(paneId: string) {
  const state = { process: "100:7" as string | null, screen: idle() as string | null };
  const deps: HoldDeps = { process: async () => state.process, screen: async () => state.screen };
  return { state, deps, note: (history = "hist-a") => noteCodexConversation(paneId, history, deps), hold: () => codexHold(paneId, deps) };
}

describe("passingState", () => {
  it("names a draft, an open question and Codex at work, and nothing for a settled screen", () => {
    expect(passingState(draft())).toBe("draft");
    expect(passingState(menu)).toBe("question");
    expect(passingState(working())).toBe("working");
    expect(passingState(idle())).toBeNull();
    expect(passingState(draft().replace("› hello there", "› /new"))).toBeNull();
    expect(passingState(draft().replace("› hello there", "› /resume 01a2"))).toBeNull();
    expect(passingState(`• Took (12s • esc to interrupt) in an answer.\n\n› Ask Codex to do anything\n\n${STATUS(A)}`)).toBeNull();
  });
});

describe("codexHold (local patch 29)", () => {
  it("lets the chat keep the conversation through a draft, a question and work, by the same process", async () => {
    const p = pane("h1");
    await p.note();
    for (const screen of [draft(), menu, working(), draft(null)]) {
      p.state.screen = screen;
      expect(await p.hold()).toMatchObject({ history_id: "hist-a" });
    }
  });

  it("ends at once for another process, another thread in the status line or a settled screen, until a read succeeds again", async () => {
    for (const change of [
      (s: { process: string | null; screen: string | null }) => { s.process = "200:9"; },
      (s: { process: string | null; screen: string | null }) => { s.process = null; },
      (s: { process: string | null; screen: string | null }) => { s.screen = working(B); },
      (s: { process: string | null; screen: string | null }) => { s.screen = idle(); },
    ]) {
      const p = pane("h2");
      await p.note();
      change(p.state);
      expect(await p.hold()).toBeNull();
      p.state.process = "100:7";
      p.state.screen = draft();
      expect(await p.hold()).toBeNull();
      await p.note();
      expect(await p.hold()).toMatchObject({ why: "draft" });
    }
  });

  it("keeps nothing it cannot tell: no read yet, or a screen that could not be read", async () => {
    const p = pane("h3");
    p.state.screen = draft();
    expect(await p.hold()).toBeNull();
    await p.note();
    p.state.screen = null;
    expect(await p.hold()).toBeNull();
    p.state.screen = draft();
    expect(await p.hold()).toMatchObject({ why: "draft" });
  });
});

describe("codexHold with another thread under a draft (local patch 29)", () => {
  it("keeps the conversation under a draft over its own thread, ends it under a draft over another", async () => {
    const p = pane("d1");
    await p.note();
    p.state.screen = draft(A);
    expect(await p.hold()).toMatchObject({ history_id: "hist-a", why: "draft" });
    p.state.screen = draft(B);
    expect(await p.hold()).toBeNull();
    p.state.screen = draft(A);
    expect(await p.hold()).toBeNull();
  });

  it("takes no id in the draft or an answer for the status line's", async () => {
    const p = pane("d2");
    await p.note();
    p.state.screen = draft(A, `compare · ${B} · later`);
    expect(await p.hold()).toMatchObject({ why: "draft" });
    p.state.screen = draft(A).replace("• An answer.", `• See · ${B} · there`);
    expect(await p.hold()).toMatchObject({ why: "draft" });
  });

  it("ends when a /resume went by unseen between reads and a draft over the resumed thread shows", async () => {
    const p = pane("d3");
    await p.note();
    p.state.screen = draft(B, "a question for the resumed one");
    expect(await p.hold()).toBeNull();
  });
});

describe("codexHold and noteCodexConversation racing (local patch 29)", () => {
  function gated(paneId: string) {
    const state = { process: "100:7", screen: idle() };
    const gates: (() => void)[] = [];
    const waiters: { count: number; arrived: () => void }[] = [];
    const deps: HoldDeps = {
      process: async () => state.process,
      screen: async () => {
        const shown = state.screen;
        await new Promise<void>((open) => {
          gates.push(open);
          for (const waiter of waiters.filter((one) => gates.length >= one.count)) { waiters.splice(waiters.indexOf(waiter), 1); waiter.arrived(); }
        });
        return shown;
      },
    };
    const waitFor = (count: number) => gates.length >= count ? Promise.resolve() : new Promise<void>((arrived) => waiters.push({ count, arrived }));
    const open = async (at: number) => { await waitFor(at + 1); gates[at]!(); };
    return { state, deps, open, waitFor, plain: { process: async () => state.process, screen: async () => state.screen } as HoldDeps, paneId };
  }

  it("gives no hold for a record replaced while it read the screen, and leaves the new record alone", async () => {
    const g = gated("r1");
    await noteCodexConversation(g.paneId, "hist-a", g.plain);
    g.state.screen = draft();
    const held = codexHold(g.paneId, g.deps);
    await noteCodexConversation(g.paneId, "hist-b", g.plain);
    await g.open(0);
    expect(await held).toBeNull();
    expect(await codexHold(g.paneId, g.plain)).toMatchObject({ history_id: "hist-b", why: "draft" });
  });

  it("never lets an older note finishing last write over a newer one", async () => {
    const g = gated("r2");
    const older = noteCodexConversation(g.paneId, "hist-a", g.deps);
    await g.waitFor(1);
    const newer = noteCodexConversation(g.paneId, "hist-b", g.deps);
    await g.open(1);
    await newer;
    await g.open(0);
    await older;
    g.state.screen = draft();
    expect(await codexHold(g.paneId, g.plain)).toMatchObject({ history_id: "hist-b" });
  });
});

describe("codexHold reading a draft of many rows and a status line Codex wrapped (local patch 29)", () => {
  const wrapped = (screen: string, id: string) => screen.replace(` · ${id}`, ` ·\n  ${id}`);
  const splitId = (screen: string, id: string) => screen.replace(id, `${id.slice(0, 19)}\n  ${id.slice(19)}`);

  it("ends under a draft of two rows over another thread, and keeps under one over its own", async () => {
    const p = pane("w1");
    await p.note();
    p.state.screen = draft(A, "first line\n  second line");
    expect(await p.hold()).toMatchObject({ why: "draft" });
    p.state.screen = draft(B, "first line\n  second line");
    expect(await p.hold()).toBeNull();
  });

  it("reads a status line wrapped at its separator or inside the id, and ends for another thread", async () => {
    for (const shape of [wrapped, splitId]) {
      const p = pane(`w2-${shape.name}`);
      await p.note();
      p.state.screen = shape(draft(A), A);
      expect(await p.hold(), shape.name).toMatchObject({ why: "draft" });
      p.state.screen = shape(draft(B), B);
      expect(await p.hold(), shape.name).toBeNull();
    }
  });

  it("reads a status line Codex wrapped over three rows on a narrow screen, as Codex 0.178 draws it at 47 columns", async () => {
    const narrow = (id: string, editor: string, hint: string) =>
      `• OK-narrow\n\n› ${editor}\n${editor === "Ask Codex to do anything" ? "\n" : ""}  GPT-6.3-Astra medium · ${id.slice(0, 19)}\n  ${id.slice(19)} · Context 100% left · /\n  home/rise/.cache/resume-iso/work\n  ${hint}\n`;
    const p = pane("w4");
    p.state.screen = narrow(A, "Ask Codex to do anything", "← for agents · ? for shortcuts");
    await p.note();
    p.state.screen = narrow(A, "a draft", "tab to queue message");
    expect(await p.hold()).toMatchObject({ why: "draft" });
    p.state.screen = narrow(B, "a draft", "tab to queue message");
    expect(await p.hold()).toBeNull();
  });

  it("reads it under a draft on a narrow screen where Codex draws no hint row, as at 47 columns", async () => {
    const shown = (id: string, editor: string) => `• OK-narrow-2\n\n› ${editor}\n\n  GPT-6.3-Astra medium · ${id.slice(0, 19)}\n  ${id.slice(19)} · Context 100% left · /\n  home/rise/.cache/resume-iso/work\n`;
    const p = pane("w5");
    p.state.screen = shown(A, "Ask Codex to do anything") + "  ← for agents · ? for shortcuts\n";
    await p.note();
    p.state.screen = shown(A, "one line draft");
    expect(await p.hold()).toMatchObject({ why: "draft" });
    p.state.screen = shown(A, "one line draft\n  second row");
    expect(await p.hold()).toMatchObject({ why: "draft" });
    p.state.screen = shown(B, "one line draft\n  second row");
    expect(await p.hold()).toBeNull();
  });

  it("still takes no id of a draft's rows or an answer for the status line's", async () => {
    const p = pane("w3");
    await p.note();
    p.state.screen = draft(A, `compare\n  · ${B} ·`);
    expect(await p.hold()).toMatchObject({ why: "draft" });
    p.state.screen = draft(A, `first\n  see ${B} there`);
    expect(await p.hold()).toMatchObject({ why: "draft" });
  });
});

describe("codexHold under a draft of several rows on an idle Codex (local patch 29R)", () => {
  // Codex at rest with a draft: no hint row, a blank row between the editor's last row and the status line (Codex 0.178)
  const typed = (id: string, text: string) => `• An answer.\n\n› ${text}\n\n  GPT-6.3-Astra medium · ${id} · Context 96% left\n`;
  const kept = async (p: ReturnType<typeof pane>, screen: string) => { p.state.screen = screen; return (await p.hold())?.why ?? null; };
  const ROWS = [
    ["one row", "first line"],
    ["two rows", "first line\n  second line"],
    ["five rows", "one\n  two\n  three\n  four\n  five"],
    ["a long line Codex wrapped", `${"a long sentence that goes on ".repeat(3)}\n  ${"and on past the edge ".repeat(3)}`],
    ["Korean", "첫 줄 한글 입력\n  둘째 줄도 한글"],
    ["a paste Codex folded", "[Pasted Content 1834 chars]\n  and a line after it"],
  ] as const;

  for (const [name, text] of ROWS) it(`keeps the conversation under ${name} over its own thread, and ends it over another`, async () => {
    const p = pane(`r29-${name}`);
    p.state.screen = idle(A);
    await p.note();
    expect(await kept(p, typed(A, text))).toBe("draft");
    expect(await kept(p, typed(B, text))).toBeNull();
    expect(await kept(p, typed(A, text))).toBeNull();
  });

  it("reads it under rows of a draft on a narrow screen whose status line Codex wrapped", async () => {
    const narrow = (id: string, editor: string) => `• OK\n\n› ${editor}\n\n  GPT-6.3-Astra medium · ${id.slice(0, 19)}\n  ${id.slice(19)} · Context 100% left · /\n  home/rise/work\n`;
    const p = pane("r29-narrow");
    p.state.screen = narrow(A, "Ask Codex to do anything") + "  ← for agents · ? for shortcuts\n";
    await p.note();
    expect(await kept(p, narrow(A, "one\n  two\n  three"))).toBe("draft");
    expect(await kept(p, narrow(B, "one\n  two\n  three"))).toBeNull();
  });

  it("connects nothing typed: ids typed over its status line keep only its own thread, and another id typed where the status line was read ends it", async () => {
    const p = pane("r29-mimic");
    p.state.screen = idle(A);
    await p.note();
    // a draft that copies a status line naming another thread: the real one, below it, still names this one
    expect(await kept(p, typed(A, `look\n\n  GPT-6.3-Astra medium · ${B} · Context 96% left`))).toBe("draft");
    expect(await kept(p, typed(A, `${B}\n  ${B}`))).toBe("draft");
    // no status line drawn under the draft: what is typed in its place may at most keep the thread already shown
    p.state.screen = `• An answer.\n\n› look\n  GPT-6.3-Astra medium · ${B} · Context 96% left\n`;
    expect(await p.hold()).toBeNull();
    expect(await kept(p, typed(A, "first\n  second"))).toBeNull();
  });

  it("keeps nothing where the place the confirmed read saw names no thread, or two", async () => {
    const p = pane("r29-none");
    p.state.screen = idle(A);
    await p.note();
    expect(await kept(p, `• An answer.\n\n› one\n  two\n\n  GPT-6.3-Astra medium · Context 96% left\n`)).toBeNull();
    const q = pane("r29-two");
    q.state.screen = idle(A);
    await q.note();
    expect(await kept(q, `• An answer.\n\n› one\n  two\n\n  GPT-6.3-Astra medium · ${A} · ${B} · Context 96% left\n`)).toBeNull();
  });

  it("ends where the status line at its confirmed shape holds a second id, the same one again, or one cut short", async () => {
    const status = (third: string) => `GPT-6.3-Astra medium · ${A} · ${third}`;
    const under = (third: string, rows: string, tail = "") => `• An answer.\n\n› ${rows}\n\n  ${status(third)}\n${tail}`;
    for (const third of [B, A, A.toUpperCase(), `${B.slice(0, 19)}…`, `${B.slice(0, 13)}…`, "ov#0123456789abcdef0123"]) {
      for (const [shape, screen] of [["two rows", under(third, "one\n  two")], ["queue hint", `• An answer.\n\n› hello\n  ${status(third)}\n  tab to queue message\n`]] as const) {
        const p = pane(`r29-dup-${third.slice(0, 6)}-${shape}`);
        p.state.screen = idle(A);
        await p.note();
        expect(await kept(p, screen), `${shape} ${third}`).toBeNull();
        expect(await kept(p, typed(A, "one\n  two")), `${shape} ${third} after`).toBeNull();
      }
    }
    // the same shape with no id beside it still keeps, and so do ids in the draft's own rows
    const q = pane("r29-dup-control");
    q.state.screen = idle(A);
    await q.note();
    expect(await kept(q, under("Context 96% left", "one\n  two"))).toBe("draft");
    expect(await kept(q, under("Context 96% left", `${B} · ${A}\n  ${A} · ${B}`))).toBe("draft");
  });

  it("ends under the queue hint where the status line's row, of another shape now, holds two ids, one twice, or another thread's", async () => {
    const hinted = (status: string, rows = "first\n  second") => `• An answer.\n\n› ${rows}\n\n  ${status}\n  tab to queue message\n`;
    for (const status of [
      `gpt-5.4 default · ${A} · ${B} · Context 96% left`, `gpt-5.4 default · ${A} · ${A} · Context 96% left`,
      `gpt-5.4 default · ${B} · Context 96% left · /work`, `gpt-5.4 default · ${A} · ${B.slice(0, 13)}… · Context 96% left`,
    ]) {
      const p = pane(`r29-hint-${status.slice(18, 30)}-${status.length}`);
      p.state.screen = idle(A);
      await p.note();
      expect(await kept(p, hinted(status)), status).toBeNull();
    }
    // ids in the draft's own rows, and a status line of another shape naming this thread alone, keep it
    const q = pane("r29-hint-keep");
    q.state.screen = idle(A);
    await q.note();
    expect(await kept(q, hinted(`gpt-5.4 default · ${A} · Context 96% left · /work`, `see ${B}\n  and ${A} · ${B}`))).toBe("draft");
    // a pane whose status line names no thread keeps its queue-hint draft, as before
    const r = pane("r29-hint-noid");
    r.state.screen = idle(null);
    await r.note();
    expect(await kept(r, hinted("gpt-5.4 default · Context 96% left"))).toBe("draft");
  });

  it("reads the status line from the row it begins on, as the confirmed read began it: wrapped under the queue hint, of another shape, past a draft that copies it", async () => {
    const confirmedAt = `• An answer.\n\n› Ask Codex to do anything\n\n  gpt-5.4 default · ${A} · Context 96% left\n  ← for agents · ? for shortcuts\n`;
    const hinted = (body: string, status: string) => `• An answer.\n\n› ${body}\n${status}\n  tab to queue message\n`;
    for (const status of [
      `\n  gpt-5.4 default · ${A} · ${B} ·\n  Context 96% left`, `\n  gpt-5.4 default · ${B} · /work ·\n  Context 96% left`,
      `\n  gpt-5.4 default · ${A} ·\n  ${A} · Context 96% left`, `  gpt-5.4 default · ${A.slice(0, 19)}\n  ${A.slice(19)} · ${B.slice(0, 13)}…`,
    ]) {
      const p = pane(`r29-line-${status.length}-${status.slice(20, 26)}`);
      p.state.screen = confirmedAt;
      await p.note();
      expect(await kept(p, hinted("first\n  second", status)), status).toBeNull();
    }
    for (const [body, status] of [
      ["first\n  second", `\n  gpt-5.4 default · ${A} ·\n  Context 96% left · /work`],
      [`first\n  gpt-5.4 default · ${B} · Context 96% left`, `  gpt-5.4 default · ${A} · Context 96% left`],
      [`first\n  see ${B} · ${A}`, `  gpt-5.4 default · ${A} ·\n  Context 96% left`],
    ] as const) {
      const p = pane(`r29-line-keep-${body.length}-${status.length}`);
      p.state.screen = confirmedAt;
      await p.note();
      expect(await kept(p, hinted(body, status)), `${body} / ${status}`).toBe("draft");
    }
  });

  it("reads it from the lowest row that begins with a model item once the model switched, past a draft that copies one", async () => {
    const confirmedAt = `• An answer.\n\n› Ask Codex to do anything\n\n  gpt-5.4 default · ${A} · Context 96% left\n  ← for agents · ? for shortcuts\n`;
    const hinted = (body: string, status: string) => `• An answer.\n\n› ${body}\n${status}\n  tab to queue message\n`;
    for (const status of [`\n  gpt-5.4 high · ${B} · /work ·\n  Context 96% left`, `\n  gpt-5.4 high · ${A} · ${B} ·\n  Context 96% left`, `\n  gpt-5.4 high · ${A} ·\n  ${A} · Context 96% left`]) {
      const p = pane(`r29-model-${status.length}-${status.slice(18, 24)}`);
      p.state.screen = confirmedAt;
      await p.note();
      expect(await kept(p, hinted("first\n  second", status)), status).toBeNull();
    }
    for (const [body, status] of [
      ["first\n  second", `\n  gpt-5.4 high · ${A} ·\n  Context 96% left`],
      [`first\n  gpt-5.4 high · ${B} · Context 96% left`, `  gpt-5.4 high · ${A} · Context 96% left`],
      // a draft's row that begins as the confirmed read did, above the real one of the switched model: the lower is it
      [`first\n  gpt-5.4 default · ${B} · Context 96% left`, `  gpt-5.4 high · ${A} · Context 96% left`],
      [`first\n  gpt-5.4 default · ${B} · Context 96% left`, `  gpt-5.4 high · ${A.slice(0, 19)}\n  ${A.slice(19)} · Context 96% left`],
    ] as const) {
      const p = pane(`r29-model-keep-${body.length}-${status.length}`);
      p.state.screen = confirmedAt;
      await p.note();
      expect(await kept(p, hinted(body, status)), `${body} / ${status}`).toBe("draft");
    }
  });

  it("ends where a status line Codex wrapped on a narrow screen holds a second id", async () => {
    const narrow = (third: string) => `• OK\n\n› one\n  two\n\n  GPT-6.3-Astra medium · ${A.slice(0, 19)}\n  ${A.slice(19)} · ${third}\n`;
    const p = pane("r29-dup-narrow");
    p.state.screen = `• OK\n\n› Ask Codex to do anything\n\n  GPT-6.3-Astra medium · ${A.slice(0, 19)}\n  ${A.slice(19)} · Context 100% left\n  ← for agents · ? for shortcuts\n`;
    await p.note();
    expect(await kept(p, narrow("Context 100% left"))).toBe("draft");
    expect(await kept(p, narrow(B))).toBeNull();
  });

  for (const editor of ["/new", "/resume", "/fork"]) it(`ends for ${editor} typed with more rows, and no draft over the old thread brings it back`, async () => {
    const p = pane(`r29-${editor}`);
    p.state.screen = idle(A);
    await p.note();
    expect(await kept(p, typed(A, `${editor}\n  more`))).toBeNull();
    expect(await kept(p, typed(A, "first\n  second"))).toBeNull();
  });

  it("ends for another process, and once another thread was seen no draft over the old one brings it back", async () => {
    const p = pane("r29-process");
    p.state.screen = idle(A);
    await p.note();
    p.state.process = "200:9";
    expect(await kept(p, typed(A, "first\n  second"))).toBeNull();
    const q = pane("r29-switch");
    q.state.screen = idle(A);
    await q.note();
    expect(await kept(q, idle(B))).toBeNull();
    expect(await kept(q, typed(A, "first\n  second"))).toBeNull();
  });
});

describe("a note begun before the record was ended (local patch 29)", () => {
  function slowProcess(paneId: string) {
    const state = { process: "100:7", screen: idle() };
    const gates: (() => void)[] = [];
    const waiters: (() => void)[] = [];
    const slow: HoldDeps = {
      process: async () => { const now = state.process; await new Promise<void>((open) => { gates.push(open); waiters.splice(0).forEach((arrived) => arrived()); }); return now; },
      screen: async () => state.screen,
    };
    const plain: HoldDeps = { process: async () => state.process, screen: async () => state.screen };
    const waiting = () => gates.length > 0 ? Promise.resolve() : new Promise<void>((arrived) => waiters.push(arrived));
    return { state, slow, plain, waiting, open: () => gates.shift()!(), paneId };
  }

  for (const [name, release] of [
    ["a settled screen (/new)", (s: { process: string; screen: string }) => { s.screen = idle(null); }],
    ["another process", (s: { process: string; screen: string }) => { s.process = "200:9"; s.screen = draft(); }],
    ["another thread in the status line", (s: { process: string; screen: string }) => { s.screen = working(B); }],
  ] as const) {
    it(`does not bring back what ${name} ended, and lets a note begun after it confirm anew`, async () => {
      const g = slowProcess(`b-${name}`);
      await noteCodexConversation(g.paneId, "hist-a", g.plain);
      const late = noteCodexConversation(g.paneId, "hist-a", g.slow);
      await g.waiting();
      release(g.state);
      expect(await codexHold(g.paneId, g.plain)).toBeNull();
      g.state.process = "100:7";
      g.open();
      await late;
      g.state.screen = draft(null);
      expect(await codexHold(g.paneId, g.plain)).toBeNull();
      g.state.screen = idle();
      await noteCodexConversation(g.paneId, "hist-c", g.plain);
      g.state.screen = draft();
      expect(await codexHold(g.paneId, g.plain)).toMatchObject({ history_id: "hist-c" });
    });
  }
});
