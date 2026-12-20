import { afterEach, expect, it, mock, spyOn } from "bun:test";
import { readFileSync } from "node:fs";
import { stripVTControlCharacters } from "node:util";
import classic49 from "../fixtures/hermes-input/classic-49.json";
import classic100 from "../fixtures/hermes-input/classic-100.json";
import resized from "../fixtures/hermes-input/modern-resize.json";
import modern49 from "../fixtures/hermes-input/modern-49.json";
import modern100 from "../fixtures/hermes-input/modern-100.json";
import * as herdr from "../herdr/client.ts";
import { freeHermesInput } from "./composer.ts";

afterEach(() => mock.restore());

const hint = "msg=interrupt · /queue · /bg · /steer · Ctrl+C cancel";
const italic = `\u001b[3m${hint}\u001b[0m`;

// Hermes 0.23.6 hides the lower rule and the ❯ while working on a narrow terminal.
function working(prompt: string, input: string, frame: string): string {
  const compact = prompt === "☤";
  const rows = [...(compact ? classic49 : classic100).busy];
  const at = rows.length - (compact ? 1 : 2);
  const body = compact ? input.replace(hint, hint.slice(0, 47)) : input;
  rows[at - 3] = `── ${frame} 💻 running ──`;
  rows[at] = `\u001b[3m\u001b[38;5;136m${prompt} \u001b[0m${body}`;
  const screen = rows.join("\n");
  return input.includes("\u001b[") ? screen : stripVTControlCharacters(screen);
}

function read(before: string, colors: string, live: string, offset: number | null = null, confirmed = colors) {
  spyOn(herdr, "paneScrollInfo").mockResolvedValue(offset === null ? null : { offset_from_bottom: offset, max_offset_from_bottom: 20, viewport_rows: 6 });
  let plain = before;
  let paint = colors;
  spyOn(herdr, "paneRead").mockImplementation(async ({ source, format }) => {
    expect(source).toBe("visible");
    const text = format === "ansi" ? paint : plain;
    if (format === "ansi") { plain = live; paint = confirmed; }
    return { text } as Awaited<ReturnType<typeof herdr.paneRead>>;
  });
  return freeHermesInput("p");
}

for (const [layout, panels] of Object.entries({ modern49, modern100, classic49, classic100 })) {
  it(`accepts the recorded ${layout} idle input below a Hermes answer`, async () => {
    const colors = panels.idle.join("\n");
    const plain = stripVTControlCharacters(colors);
    await expect(read(plain, colors, plain)).resolves.toBe(plain);
  });

  it(`accepts only the italic hint across two recorded ${layout} redraws`, async () => {
    const colors = panels.busy.join("\n");
    const before = stripVTControlCharacters(colors);
    const live = stripVTControlCharacters(panels["busy-next"].join("\n"));
    expect(live).not.toBe(before);
    await expect(read(before, colors, live, null, panels["busy-next"].join("\n"))).resolves.toBe(live);
    await expect(read(before, before, live)).rejects.toMatchObject({ code: "input_draft" });
  });

  it(`matches soft-wrapped output above the recorded ${layout} composer`, async () => {
    const width = layout.endsWith("49") ? 49 : 100;
    const line = "x".repeat(width);
    const wrapped = (rows: string[]) => [line, line, "end", ...rows.slice(3)].join("\n");
    const joined = (rows: string[]) => stripVTControlCharacters([line + line + "end", ...rows.slice(3)].join("\n"));
    const colors = wrapped(panels.busy);
    const confirmed = wrapped(panels["busy-next"]);
    const before = joined(panels.busy);
    const live = joined(panels["busy-next"]);
    for (const offset of [null, 0]) {
      await expect(read(before, colors, live, offset, confirmed)).resolves.toBe(live);
      await expect(read(before, colors.replace("end", "changed"), live, offset, confirmed)).rejects.toMatchObject({ code: "input_draft" });
      await expect(read(before, colors, live, offset, "extra\n" + confirmed)).rejects.toMatchObject({ code: "input_draft" });
      await expect(read(before, colors, live + "\n ", offset, confirmed)).rejects.toMatchObject({ code: "input_draft" });
    }
  });

  for (const state of ["idle-draft", "busy-draft"] as const) {
    it(`protects a pasted divider and bare prompt in the recorded ${layout} ${state}`, async () => {
      const captured = panels[state].join("\n");
      const divider = "─".repeat(layout.endsWith("49") ? 49 : 100);
      for (const tail of ["──────────\n☤", "──────────\n❯", `${divider}\n❯`, ` ☤ fixture-model · 20s\n${divider}\n❯`]) {
        const colors = captured.replace("──────────\n☤", tail);
        expect(colors).toContain(tail);
        const plain = stripVTControlCharacters(colors);
        await expect(read(plain, colors, plain)).rejects.toMatchObject({ code: "input_draft" });
      }
    });
  }
}

it("matches soft-wrapped output when the paint trimmed spaces at the edge", async () => {
  const start = "x".repeat(47);
  const colors = [start, "end", ...modern49.busy].join("\n");
  const plain = stripVTControlCharacters(colors).replace(start + "\n", start + "  ");
  await expect(read(plain, colors, plain)).resolves.toBe(plain);
  const short = plain.replace(start + "  ", start + " ");
  await expect(read(short, colors, short)).rejects.toMatchObject({ code: "input_draft" });
});

it("refuses an extra short row that cannot be a soft wrap", async () => {
  const colors = ["short", "row", ...modern49.busy].join("\n");
  const plain = stripVTControlCharacters(colors).replace("short\nrow", "shortrow");
  await expect(read(plain, colors, plain)).rejects.toMatchObject({ code: "input_draft" });
});

it("refuses a typed status bar, divider and arrow while Hermes hides its frame during resize", async () => {
  const rule = "─".repeat(49);
  const footer = " ☤ fixture-model · 9s · ~/sample";
  const draft = ["private first line", "notes", "two", "three", "four", " ☤ model", "last", rule, "❯", footer];
  for (const rows of [
    resized.suppressed, resized.restored, draft.slice(-8), [rule, ...draft.slice(-8), footer],
    ["❯ private", " ☤ model", "last", rule, "❯", footer], ["❯ private", rule, "❯", footer],
  ]) {
    const colors = rows.join("\n");
    const text = stripVTControlCharacters(colors);
    await expect(read(text, colors, text)).rejects.toMatchObject({ code: "input_draft" });
  }
});

it("checks styles in both views even when the text stays the same", async () => {
  for (const panel of [modern49.idle, classic100.busy]) {
    const colors = panel.join("\n");
    const text = stripVTControlCharacters(colors);
    await expect(read(text, colors, text, 0, text)).rejects.toMatchObject({ code: "input_draft" });
    await expect(read(text, text, text, 0, colors)).rejects.toMatchObject({ code: "input_draft" });
  }
});

it("refuses extra text after a malformed color sequence", async () => {
  const rows = [...modern49.idle];
  rows[rows.length - 2] += "\u001b[38;9mextra";
  const colors = rows.join("\n");
  const text = stripVTControlCharacters(colors);
  await expect(read(text, colors, text)).rejects.toMatchObject({ code: "input_draft" });
});

it("refuses an unframed italic hint during an attach redraw", async () => {
  const colors = modern49.idle.at(-2)!;
  const text = stripVTControlCharacters(colors);
  await expect(read(text, colors, text)).rejects.toMatchObject({ code: "input_draft" });
});

it("does not take a typed prompt and italic-looking text under unstyled rules for a Hermes frame", async () => {
  const plain = modern49.idle.map(stripVTControlCharacters);
  plain[plain.length - 2] = modern49.idle.at(-2)!;
  const colors = plain.join("\n");
  const text = stripVTControlCharacters(colors);
  await expect(read(text, colors, text)).rejects.toMatchObject({ code: "input_draft" });
});

for (const [width, panels] of Object.entries({ 49: modern49, 100: modern100 })) {
  it(`refuses a modern ${width}-column idle prompt under a working spinner`, async () => {
    const rows = [...panels.idle];
    const top = rows.length - (width === "49" ? 3 : 4);
    rows[top] = panels.busy[top]!;
    const colors = rows.join("\n");
    const plain = stripVTControlCharacters(colors);
    await expect(read(plain, colors, plain)).rejects.toMatchObject({ code: "input_draft" });
  });
}

it("refuses the ninth line of a modern draft when the real prompt scrolled off", async () => {
  const draft = ["private first line", "notes", "two", "three", "four", "──────────", "☤", "──────────", "❯"];
  const colors = readFileSync(new URL("../fixtures/hermes-input/modern-49-clipped.ansi", import.meta.url), "utf8");
  const plain = stripVTControlCharacters(colors);
  expect(plain.split("\n").slice(1, -2)).toEqual(draft.slice(-8));
  for (const drawn of [colors, colors.replace("──────────\n☤\n──────────", "five\nsix\n" + "─".repeat(49))]) {
    const text = stripVTControlCharacters(drawn);
    await expect(read(text, drawn, text)).rejects.toMatchObject({ code: "input_draft" });
  }
});

it.each(["busy-attachment", "busy-attached-draft"] as const)("refuses the recorded input with an image badge (%s)", async (state) => {
  const colors = classic49[state].join("\n");
  const plain = stripVTControlCharacters(colors);
  await expect(read(plain, colors, plain)).rejects.toMatchObject({ code: "input_draft" });
});

it.each(["☤", "☤ ❯"])("allows the working Hermes %s hint while the spinner advances", async (prompt) => {
  const live = working(prompt, hint, "⠴");
  await expect(read(working(prompt, hint, "⠼"), working(prompt, italic, "⠦"), live)).resolves.toBe(live);
});

it.each(["☤", "☤ ❯"])("refuses the same words typed into working Hermes %s", async (prompt) => {
  const typed = working(prompt, hint, "⠴");
  await expect(read(typed, typed, typed)).rejects.toMatchObject({ code: "input_draft" });
});

it("refuses a draft typed after the colored read", async () => {
  const colors = working("☤", italic, "⠴");
  await expect(read(stripVTControlCharacters(colors), colors, working("☤", "draft ❯", "⠦"))).rejects.toMatchObject({ code: "input_draft" });
});

it("refuses the hint from a scrolled viewport", async () => {
  const colors = working("☤", italic, "⠴");
  const plain = stripVTControlCharacters(colors);
  await expect(read(plain, colors, plain, 3)).rejects.toMatchObject({ code: "input_draft" });
});

it("refuses a composer that changed before the colored read", async () => {
  const colors = working("☤ ❯", italic, "⠴");
  await expect(read(working("☤ ❯", "editing", "⠼"), colors, stripVTControlCharacters(colors))).rejects.toMatchObject({ code: "input_draft" });
});

it.each(["❯", "\n  second line", "first\n  ❯", "\n  ───────────", "❯\n" + "─".repeat(49)])("refuses a compact draft containing %j", async (input) => {
  const draft = working("☤", input, "⠦");
  await expect(read(draft, draft, draft)).rejects.toMatchObject({ code: "input_draft" });
});

it.each(["☤", "☤ ❯"])("keeps a divider and arrow in a multiline %s draft", async (prompt) => {
  for (const tail of ["  ───────────\n  ❯", "──────────────\n☤", "─".repeat(49) + "\n❯"]) {
    const draft = working(prompt, "first\n" + tail, "⠦");
    await expect(read(draft, draft, draft)).rejects.toMatchObject({ code: "input_draft" });
  }
});

it.each([null, 0])("refuses colors from a different screen height at scroll offset %s", async (offset) => {
  const colors = working("☤", italic, "⠴");
  const plain = stripVTControlCharacters(colors);
  await expect(read(plain, `older output\n${colors}`, plain, offset)).rejects.toMatchObject({ code: "input_draft" });
  await expect(read(plain, `${colors}\n \n `, plain, offset)).rejects.toMatchObject({ code: "input_draft" });
});

it("does not take a background color for an italic working hint", async () => {
  const colors = working("☤", "\u001b[48;5;234mdraft\u001b[0m", "⠴");
  const plain = stripVTControlCharacters(colors);
  await expect(read(plain, colors, plain)).rejects.toMatchObject({ code: "input_draft" });
});
