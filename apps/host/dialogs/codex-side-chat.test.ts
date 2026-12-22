import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { codexColumnsOf } from "./codex-side-chat.ts";
import { boxOnScreen } from "./own-box.ts";

const FIXTURES = join(import.meta.dir, "../fixtures"), box = boxOnScreen("codex")!;
const windows = readFileSync(join(FIXTURES, "codex-side-chat-windows.txt"), "utf8").split(/^## /m).slice(1)
  .map((section) => ({ name: section.slice(0, section.indexOf("\n")), screen: section.slice(section.indexOf("\n") + 1).trimEnd() }));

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
});
