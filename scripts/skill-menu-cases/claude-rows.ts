import assert from "node:assert/strict";
import type { SlashCommand } from "../../packages/protocol/protocol.ts";
import type { CaseRun } from "../skill-menu-case.ts";

export const agent = "claude";
export const pane = "flaky";
const LONG = "release-workflows:prepare-the-release-notes-for-the-next-version";
export const commands: SlashCommand[] = [
  { name: LONG, description: "Draft them from the merged changes", source: "user" },
  { name: LONG, description: "Read them out before they are published", source: "project" },
  { name: LONG, description: "Check every note against its change", source: "skill", origin: "plugin" },
  { name: "skill-mine", description: "Turn a document into speech", source: "skill", origin: "user" },
  { name: "skill-check-each-database-migration-before-it-runs", description: "Read a migration", source: "skill", origin: "project" },
  { name: "skill-agent", description: "Make a skill", source: "skill", origin: "bundled" },
  { name: "skill-added", description: "Look at the setup", source: "skill", origin: "plugin" },
  { name: "tidy", description: "Put the folder in order.", source: "builtin" },
  ...Array.from({ length: 12 }, (_, index): SlashCommand => ({ name: `page-${index + 1}`, description: "Open this page", source: "project" })),
];
export const turnText = "/skill-mine docs/guide.md";
export const chips = ["/skill-mine"];
// 520 is a narrow window that still draws a row on one line
export const widths = [1280, 520, 390, 320] as const;

const rowParts = (menu: CaseRun["menu"]) => menu.evaluate((node) => {
  const close = node.querySelector(".composer-menu-close")!.getBoundingClientRect();
  const words = (element: Element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    return range.getBoundingClientRect();
  };
  return [...node.querySelectorAll<HTMLElement>(".menu-item")].map((row) => {
    const box = row.getBoundingClientRect(), icon = row.querySelector(":scope > svg")?.getBoundingClientRect();
    const main = row.querySelector(".menu-item-main")!, name = main.getBoundingClientRect();
    const hint = row.querySelector(".menu-item-hint")!, says = hint.getBoundingClientRect();
    const label = row.querySelector(".composer-menu-source"), source = label?.getBoundingClientRect();
    const middle = (rect: DOMRect) => rect.top + rect.height / 2;
    const covers = (rect: DOMRect) => Math.min(rect.right, close.right) - Math.max(rect.left, close.left) > 0.5 && Math.min(rect.bottom, close.bottom) - Math.max(rect.top, close.top) > 0.5;
    return {
      book: row.querySelector(":scope > svg.lucide-book-open") !== null, ink: [main, label, row.querySelector(":scope > svg")].flatMap((element) => (element ? [getComputedStyle(element).color] : [])), ground: getComputedStyle(node).backgroundColor,
      name: main.textContent, says: hint.textContent, source: label?.textContent ?? null, icon: icon !== undefined, height: Math.round(box.height),
      nameWidth: Math.round(name.width), hintWidth: Math.round(says.width),
      oneLine: [icon, source].every((rect) => rect === undefined || Math.abs(middle(rect) - middle(name)) <= 3),
      inside: [icon, name, says, source].every((rect) => rect === undefined || (rect.left >= box.left - 0.5 && rect.right <= box.right + 0.5)),
      sourceCovered: source !== undefined && covers(source),
      nameStart: Math.round(words(main).right), hintStart: Math.round(words(hint).right), under: says.top >= name.bottom - 1,
      sourceToEnd: source === undefined ? null : Math.round(source.left - box.left),
    };
  });
});

export const expect = async (run: CaseRun): Promise<void> => {
  const { page, width, box, menu } = run;
  const list = async (text: string): Promise<void> => {
    await run.clear();
    await box.fill(text);
    await menu.locator(".menu-item").first().waitFor();
  };

  await run.scenario(`commands sharing a long name keep their icon, source and description at ${width}px`, `long-${width}.png`, async (capture) => {
    await list("/page-12");
    const [short] = await rowParts(menu);
    await list("/release-w");
    const rows = await rowParts(menu);
    await capture();
    assert.equal(rows.length, 3);
    assert.deepEqual(new Set(rows.map((row) => row.source ?? (row.icon ? "icon" : null))), new Set(["Project", "User", "icon"]));
    for (const row of rows) {
      const told = `${row.source ?? "the skill"} at ${width}px: ${JSON.stringify(row)}`;
      assert.ok(row.oneLine, `the icon, the name and the source share a line, ${told}`);
      assert.ok(row.inside && !row.sourceCovered, `nothing leaves the row or runs under the close button, ${told}`);
      assert.ok(row.nameWidth >= 100 && row.hintWidth >= 60, `the name and the description both keep room, ${told}`);
      assert.equal(row.height, short!.height, `a long name makes the row no taller, ${told}`);
    }
  });

  await run.scenario(`the close button covers no source of a scrolled list at ${width}px`, `scrolled-${width}.png`, async (capture) => {
    await list("/page");
    const end = await menu.evaluate((node) => node.scrollHeight - node.clientHeight);
    assert.ok(end > 60, `the list scrolls: ${end}`);
    const covered = new Set<string | null>();
    for (let top = 0; top <= end; top += 9) {
      await menu.evaluate((node, to) => new Promise<void>((done) => { node.scrollTop = to; requestAnimationFrame(() => requestAnimationFrame(() => done())); }), top);
      for (const row of await rowParts(menu)) if (row.sourceCovered) covered.add(row.name);
      if (top === 54) await capture();
    }
    assert.deepEqual([...covered], []);
    for (let step = 0; step < 11; step++) await box.press("ArrowDown");
    for (let step = 0; step < 9; step++) await box.press("ArrowUp");
    await menu.evaluate(() => new Promise<void>((done) => { requestAnimationFrame(() => requestAnimationFrame(() => done())); }));
    assert.deepEqual((await rowParts(menu)).filter((row) => row.sourceCovered).map((row) => row.name), [], "after the arrow keys");
  });

  await run.scenario(`the chosen row is marked in forced colours at ${width}px`, `forced-${width}.png`, async (capture) => {
    await page.emulateMedia({ forcedColors: "active" });
    try {
      await list("/page");
      const second = menu.locator(".menu-item").nth(1);
      const before = await second.screenshot();
      await box.press("ArrowDown");
      assert.equal(await second.getAttribute("aria-selected"), "true");
      const after = await second.screenshot();
      await capture();
      const mark = await second.evaluate((row) => { const style = getComputedStyle(row); return { style: style.outlineStyle, width: parseFloat(style.outlineWidth) }; });
      assert.ok(!before.equals(after), "choosing a row changes how it is drawn");
      assert.ok(mark.style === "solid" && mark.width >= 2, `the chosen row has an outline: ${JSON.stringify(mark)}`);
    } finally { await page.emulateMedia({ forcedColors: "none" }); }
  });

  await run.scenario(`a row is heard in the order it is read at ${width}px`, null, async () => {
    const heard = async (text: string): Promise<string[]> => {
      await list(text);
      const session = await page.context().newCDPSession(page);
      try {
        const { nodes } = await session.send("Accessibility.getFullAXTree");
        return nodes.filter((node) => node.role?.value === "option").map((node) => String(node.name?.value));
      } finally { await session.detach(); }
    };
    // a phone draws the source on the name's line, over the description
    const order = (name: string, says: string, source: string): string => (width <= 480 ? [name, source, says] : [name, says, source]).join(", ");
    assert.deepEqual(new Set(await heard("/release-w")), new Set([
      order(`/${LONG}`, "Draft them from the merged changes", "User"),
      order(`/${LONG}`, "Read them out before they are published", "Project"),
      order(`/${LONG}`, "Check every note against its change", "Plugin skill"),
    ]));
    assert.deepEqual(await heard("/tidy"), [order("/tidy", "Put the folder in order", "Built in")]);
  });

  await run.scenario(`a filtered skill says in words where it comes from at ${width}px`, `skills-${width}.png`, async (capture) => {
    const words = { "/skill-mine": "User", "/skill-check-each-database-migration-before-it-runs": "Project", "/skill-agent": "Built in", "/skill-added": "Plugins" };
    const check = async (what: string): Promise<void> => {
      await list("/skill-");
      const rows = await rowParts(menu);
      assert.deepEqual(Object.fromEntries(rows.map((row) => [row.name, row.source])), words, what);
      for (const row of rows) {
        const told = `${what}: ${JSON.stringify(row)}`;
        assert.ok(row.book, `every skill has the book, ${told}`);
        assert.ok(row.oneLine && row.inside && !row.sourceCovered && row.nameWidth >= 60, `the book, the name and the words share a line, whole, ${told}`);
        assert.ok(row.ink.length === 3 && !row.ink.includes(row.ground), `all three are drawn in another colour than the menu, ${told}`);
      }
    };
    await check("as set");
    await capture();
    await page.emulateMedia({ forcedColors: "active" });
    try {
      await check("forced colours");
      await page.screenshot({ path: `${process.env.UI_EVIDENCE_DIR ?? "evidence"}/agent-skill-menu/claude-rows/skills-forced-${width}.png` });
    } finally { await page.emulateMedia({ forcedColors: "none" }); }
    assert.equal(await page.locator(".chat-turn-user .markdown-skill svg.lucide-book-open").count(), 1, "the chat's skill has the same book");
  });

  await page.evaluate(() => { document.documentElement.dir = "rtl"; });
  await run.scenario(`rows mirror right to left at ${width}px`, `rtl-${width}.png`, async (capture) => {
    for (const text of ["/release-w", "/page"]) {
      await list(text);
      const rows = await rowParts(menu);
      if (text === "/page") await capture();
      for (const row of rows) {
        const told = JSON.stringify(row);
        assert.ok(row.inside && !row.sourceCovered, `nothing leaves the row or runs under the close button: ${told}`);
        if (row.under) assert.ok(Math.abs(row.hintStart - row.nameStart) <= 2, `the description starts under its name: ${told}`);
        assert.ok(row.sourceToEnd === null || row.sourceToEnd <= 60, `the source stands at the row's end: ${told}`);
      }
    }
  });
  await run.scenario(`the note mirrors right to left at ${width}px`, `rtl-note-${width}.png`, async (capture) => {
    await box.fill("/zzz");
    const note = page.locator(".chat-inline-state", { hasText: "No command matches" });
    await note.waitFor();
    await capture();
    const [words, close] = await note.evaluate((line) => {
      const range = document.createRange();
      range.selectNodeContents(line);
      return [Math.round(range.getBoundingClientRect().left), Math.round(document.querySelector(".composer-menu-close")!.getBoundingClientRect().right)] as const;
    });
    assert.ok(words >= close, `the note ends before the close button: ${words} and ${close}`);
  });
};
