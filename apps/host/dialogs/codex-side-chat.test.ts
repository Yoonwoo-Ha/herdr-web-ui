import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { codexOwnScreenOpen } from "./codex.ts";
import { codexChatInFront, codexColumnsOf, SIDE_FOOTER } from "./codex-side-chat.ts";
import { boxOnScreen } from "./own-box.ts";

const FIXTURES = join(import.meta.dir, "../fixtures"), box = boxOnScreen("codex")!;
const sections = (file: string) => readFileSync(join(FIXTURES, file), "utf8").split(/^## /m).slice(1)
  .map((section) => ({ name: section.slice(0, section.indexOf("\n")), screen: section.slice(section.indexOf("\n") + 1).trimEnd() }));
const windows = sections("codex-side-chat-windows.txt");
// 0.179.0 on Linux: the two columns, the one a narrow pane has room for, and the one of --no-alt-screen
const layouts = sections("codex-side-chat-layouts-0.179.0.txt");

describe("Codex with a Side Chat open", () => {
  it("says which box takes the keys: its own last row does, over a draft in either or in both, and in a turn", () => {
    expect(windows).toHaveLength(20);
    for (const { name, screen } of windows) {
      const { front, main, side } = codexColumnsOf(screen), says = name.includes(", main") ? "main" : "side";
      // an approval has the place of the box: with one in the main column nothing says where the keys go
      const card = name.includes("approval");
      expect([name, front]).toEqual([name, card && says === "main" ? null : says]);
      expect([name, box.drawn(main), box.drawn(side)]).toEqual([name, !(card && says === "main"), !(card && says === "side")]);
      expect([name, box.shown(screen)]).toEqual([name, says === "main" && !card]);
    }
  });

  it("says so on the screens of 0.171 and 0.179 on Linux too", () => {
    const files = readdirSync(FIXTURES).filter((file) => file.startsWith("codex-btw-"));
    expect(files).toHaveLength(8);
    for (const file of files) expect([file, codexColumnsOf(readFileSync(join(FIXTURES, file), "utf8")).front]).toEqual([file, file.includes("-main-") ? "main" : "side"]);
  });

  // its shortcuts and a shell command have a last row of their own (codex-small-panes-windows.txt, codex-boxes-windows-80.txt)
  it.each(["  ? / esc close", "                Shell mode · ⚠ 1 warning · f2 to view"])("is not sure of the side while the main box is there over another last row (%j)", (foot) => {
    for (const name of ["herdr-core, main", "Herdr 1, main"]) {
      const { screen } = windows.find((recorded) => recorded.name === name)!, rows = screen.split("\n"), at = rows.at(-1)!.indexOf("│");
      const { front, main } = codexColumnsOf([...rows.slice(0, -1), foot.padEnd(at) + rows.at(-1)!.slice(at)].join("\n"));
      expect([name, front, main.split("\n").at(-1)]).toEqual([name, null, foot]);
    }
  });

  it("knows the editor that the main column says is open, beside the side chat, and none without those words", () => {
    const mains = windows.filter(({ name }) => name.includes(", main") && !name.includes("approval"));
    expect(mains.length).toBeGreaterThan(3);
    for (const { name, screen } of windows) expect([name, box.editing(screen)]).toEqual([name, false]);
    for (const { name, screen } of mains) {
      const rows = screen.split("\n"), at = rows.at(-1)!.indexOf("│"), says = "  Save and close external editor to continue.";
      expect([name, box.editing([...rows.slice(0, -1), says.slice(0, at).padEnd(at) + rows.at(-1)!.slice(at)].join("\n"))]).toEqual([name, true]);
    }
  });

  it("cuts at the line between the columns, not at one an answer or a message has", () => {
    const { screen } = windows.find(({ name }) => name === "herdr-core, main with a draft")!;
    // wide characters take two places each
    const drawn = screen.replace("› main words", "› 한 │ 표   ");
    expect(codexColumnsOf(drawn).main).toContain("\n› 한 │ 표\n");
    expect(codexColumnsOf(drawn).front).toBe("main");
  });

  it("is one column without a Side Chat, a quoted one included", () => {
    for (const screen of ["› hello\n\n  model · ~/work", "• it draws\n │ Side chat  ×     +\n\n› look at this ctrl+/ for side\n\n  model · ~/work",
      "› Explain │ Ask a follow-up question\n\n  model · ~/work", "› why this:\n       │ Side chat  ×     +\n  ›    │› Ask a follow-up question\n  a · ^/ for side │\n\n  model · ~/work"]) expect(codexColumnsOf(screen)).toEqual({ main: screen, side: "", front: "main" });
  });

  it("tells nothing of the two columns Codex drew before 0.171, without tabs", () => {
    expect(codexColumnsOf("a │ b\n› │› Ask a follow-up question\n  model · ~ │ Side from main thread · ^/ to switch").front).toBeNull();
  });

  it("says which of the two has the keys where only one is on the screen, at rest, at work and without the alternate screen", () => {
    expect(layouts).toHaveLength(23);
    for (const { name, screen } of layouts) expect([name, codexChatInFront(screen)]).toEqual([name, name.includes(": main") ? "main" : "side"]);
    for (const { name, screen } of windows) if (!name.includes("approval")) expect([name, codexChatInFront(screen)]).toEqual([name, name.includes(", main") ? "main" : "side"]);
  });

  it("takes a footer that names the side chat in words not recorded for the side chat's", () => {
    const { screen } = layouts.find(({ name }) => name === "herdr-core, 110 columns, --no-alt-screen: side")!;
    expect(codexChatInFront(screen.replace("Side 1/1 from main · ", "Side 2/3 from main · main needs an answer (1) · "))).toBe("side");
  });

  it("knows a side chat by its box or its tabs in a pane too narrow for the footer, with a row more above it too", () => {
    const { screen } = layouts.find(({ name }) => name === "herdr-core, 50 columns: side")!, inline = screen.split("\n").slice(1).join("\n");
    expect(screen).not.toContain("Side from");
    for (const shown of [screen, `a row above\n${screen}`, inline]) expect(codexChatInFront(shown)).toBe("side");
    const drafted = (rows: string) => rows.replace("› Ask a follow-up question", "› a draft").replace(/← for agents · \? for shortcuts/, "");
    expect(codexChatInFront(`a row above\n${drafted(screen)}`)).toBe("side");
    // nothing on it says which
    expect(codexChatInFront(drafted(inline))).toBeNull();
  });

  it("reads every word Codex 0.179.0 has for how the main one stands", () => {
    // from its program: "main" and "parent" with these
    for (const state of ["needs input", "needs approval", "failed", "closed", "finished"]) {
      expect(SIDE_FOOTER.test(`Side from main thread · main ${state} · ^/ to switch · ^c to archive`)).toBe(true);
    }
  });

  it("says neither for a screen without a box, as while Codex draws it again", () => {
    for (const screen of ["", "\n\n", "• an answer\n\n  model · ~/work"]) expect(codexChatInFront(screen)).toBeNull();
  });

  it("says main for a Codex without a side chat and for an answer that quotes one", () => {
    const footer = "  ← for agents · Side from main thread · ^/ to switch · ^c to archive";
    for (const screen of ["› Ask Codex to do anything\n\n  model · ~/work\n  ← for agents · ? for shortcuts",
      `• it draws\n Side chat  ×     +  ›\n${footer}\n\n› Ask Codex to do anything\n\n  model · ~/work\n  ← for agents · ? for shortcuts`,
      ` Side chat  ×     +  ›\n${footer}\n\n› Ask Codex to do anything\n\n  model · ~/work\n  ← for agents · ? for shortcuts`]) expect(codexChatInFront(screen)).toBe("main");
  });

  // ctrl+c in a side chat; the Enter behind a pasted message answers it
  it("knows the question whether to archive the side chat for a screen of Codex's own", () => {
    const asked = layouts.filter(({ name }) => name.endsWith(": asked to archive"));
    expect(asked).toHaveLength(4);
    for (const { name, screen } of layouts) expect([name, codexOwnScreenOpen(screen)]).toEqual([name, name.endsWith(": asked to archive")]);
    // an answer that quotes it, over a box with hints, with its shortcuts shown, or with text, over which Codex draws no hints
    const { screen } = asked.find(({ name }) => name === "herdr-core, 90 columns: asked to archive")!;
    for (const quoted of [`${screen}\n  ← for agents · ? for shortcuts`, `${screen}\n  ? / esc close`,
      screen.replace("› Ask a follow-up question", "› a message"), screen.replace("› Ask a follow-up question", "! dir")]) expect(codexOwnScreenOpen(quoted)).toBe(false);
  });
});
