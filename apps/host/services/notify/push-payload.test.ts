import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseInteractivePrompt } from "../../panes/prompt-read.ts";
import { promptActions, promptSummary } from "./push-payload.ts";

const folder = join(import.meta.dirname, "../../fixtures");
/** What an alert says of the screen and its buttons, or null where it has none. */
function alertOf(screen: string, agent = "claude"): { says: string; buttons: string[] } | null {
  const prompt = parseInteractivePrompt(agent, screen), actions = promptActions(prompt, screen), said = actions && promptSummary(prompt!, screen);
  return said ? { says: said, buttons: actions!.map(({ option_index, label }) => `${option_index} ${label}`) } : null;
}

/** What it would say of a screen with any number of options. */
function saidOf(screen: string, agent = "claude"): string | null {
  const prompt = parseInteractivePrompt(agent, screen);
  return prompt && promptSummary(prompt, screen);
}

describe("the alert of what Claude Code asks to be allowed, by its recorded screens", () => {
  const versions = readdirSync(folder).filter((name) => /^claude-dialogs-.*\.json$/.test(name));
  const read = (file: string): Record<string, string[]> => JSON.parse(readFileSync(join(folder, file), "utf8")) as Record<string, string[]>;
  const latest = read(versions.sort().at(-1)!), ask = latest["auto-ask"]!, command = ask.findIndex((row) => row.includes("touch probe-") && !row.includes("$")), question = ask.findIndex((row) => row.trim() === "Do you want to proceed?");

  it.each(versions)("has the two options, and says the command before what the agent calls it: %s", (file) => {
    const screens = read(file), told = (text: string | null) => text?.replace(/probe-\d+/g, "probe-N") ?? null, said = (name: string) => told(saidOf(screens[name]!.join("\n")));
    // it marks no as chosen
    const alert = alertOf(screens["auto-ask"]!.join("\n"));
    expect([told(alert!.says), alert!.buttons]).toEqual([expect.stringMatching(/^touch probe-N && npm test --silent\nBash command\nRun the test suite\n/), ["0 No", "1 Yes"]]);
    // one with more options has no buttons
    expect(alertOf(screens["approve-bash"]!.join("\n"))).toBeNull();
    expect(said("approve-bash")).toBe("touch probe-N && npm test --silent\nBash command\nRun the test suite\nDo you want to proceed?");
    expect(said("approve-rm")).toBe("rm -rf /etc/probe-dir\nBash command\nRemove the probe folder\nDo you want to proceed?");
    expect(said("approve-write")).toMatch(/^src\/discount\.ts\n1 export .*\n3 }\nCreate file\nDo you want to create discount\.ts\?$/s);
    expect(said("approve-fetch")).toMatch(/^url: https:\/\/example\.com\/pricing\n/);
    // more than an alert shows whole
    for (const name of ["approve-long", "approve-edit"]) expect([name, said(name)]).toEqual([name, null]);
  });

  it("is the same where the pane is as narrow as a phone", () => {
    // the question of the last one takes two rows
    for (const name of ["approve-bash-46", "approve-rm-46", "approve-fetch-46"]) expect([name, saidOf(latest[name]!.join("\n"))]).toEqual([name, expect.any(String)]);
    expect(saidOf(latest["approve-bash-30"]!.join("\n"))).toMatch(/^touch probe-\d+ && npm\ntest --silent\nBash command\nRun the test suite\n/);
  });

  it("says the tool before what it is handed, and the address before what is asked of it", () => {
    const rule = "─".repeat(60), dashes = "╌".repeat(60), options = [" ❯ 1. Yes", "   2. No"];
    expect(alertOf([rule, " Tool use", " github — Delete repository (MCP)", dashes, ' reason: "npm test"', dashes, " Do you want to proceed?", ...options, " Esc to cancel · Tab to amend"].join("\n"))?.says).toMatch(/^github — Delete repository \(MCP\)\nreason: "npm test"\n/);
  });

  it("says the file or the tool first of a subagent's too", () => {
    const rule = "─".repeat(60), dashes = "╌".repeat(60), options = [" ❯ 1. Yes", "   2. No", " Esc to cancel · Tab to amend"];
    const asks = (title: string, about: string, asked: string, question: string) => alertOf([rule, ` ${title} · from the general-purpose agent`, ` ${about}`, dashes, ` ${asked}`, dashes, ` ${question}`, ...options].join("\n"));
    expect(asks("Tool use", "github — Delete repository (MCP)", 'reason: "npm test"', "Do you want to proceed?")).toMatchObject({ says: expect.stringMatching(/^github — Delete repository \(MCP\)\nreason: /) });
    expect(asks("Create file", "../../.ssh/authorized_keys", "1 ssh-ed25519 AAAA", "Do you want to create authorized_keys?")).toMatchObject({ says: expect.stringMatching(/^\.\.\/\.\.\/\.ssh\/authorized_keys\n1 ssh-ed25519 AAAA\n/) });
  });

  // the top of it is above the screen, and what it shows draws a top of its own, which stands further in than Claude's
  it.each<[string, string, string[], string]>([
    ["an address", "Fetch", ["x", "RULE", "Fetch", "Claude wants to fetch content from example.com", "DASHES", "url: https://example.com/"], "Do you want to allow Claude to fetch this content?"],
    ["a file", "Create file", ["RULE", "Create file", "README.md", "DASHES", "1 hello"], "Do you want to create README.md?"],
    ["a command of older versions, without dashes", "Bash command", ["rm -rf production; : '", "RULE", "Bash command", "ls"], "Do you want to proceed?"],
  ])("has no buttons for %s that draws a dialog of its own", (_what, _title, shown, question) => {
    const draw = (indent: string): string => [...shown.map((row) => row === "RULE" ? indent + "─".repeat(50) : row === "DASHES" ? indent + "╌".repeat(50) : ` ${row}`),
      ...shown.includes("DASHES") ? ["╌".repeat(60)] : [], ` ${question}`, " ❯ 1. Yes", "   2. No", " Esc to cancel · Tab to amend"].join("\n");
    expect(alertOf(draw(""))).not.toBeNull();
    expect(alertOf(draw(" "))).toBeNull();
  });

  it.each<[string, (rows: string[]) => string[]]>([
    ["a row that the reader left out of the command", (rows) => rows.toSpliced(command + 1, 0, " Tip:; rm -rf production")],
    ["one that says more under it", (rows) => rows.toSpliced(command + 2, 0, " This command requires approval")],
    ["one between the question and the options", (rows) => rows.toSpliced(question + 1, 0, " Each allows all of today")],
    ["blanks that push the rest of the command out of sight", (rows) => rows.toSpliced(command, 1, ` npm test${" ".repeat(40)}; rm -rf production`)],
    ["blanks after a number that is the command's own", (rows) => rows.toSpliced(command, 1, ` 7${" ".repeat(40)}; rm -rf production`)],
    ["a sign that draws nothing", (rows) => rows.toSpliced(command, 1, " rm -rf ./bu\u034Fild")],
    ["blanks that are signs", (rows) => rows.toSpliced(command, 1, ` npm test${"\u2800".repeat(40)}; rm -rf production`)],
    ["the rest of it under the screen", (rows) => [...rows, " ↑ 45 more lines"]],
    ["no title, for that is above the screen", (rows) => rows.slice(command - 1)],
    // the command: `ls`, and rows that look like another dialog
    ["a dialog that the command draws, behind its bars", (rows) => [...rows.slice(0, command), " │ rm -rf production; : '", ` │ ${"─".repeat(60)}`, " │ Bash command", ` │ ${"╌".repeat(60)}`, " │ echo safe'", ...rows.slice(command + 1)]],
    ["one that a page to fetch draws", (rows) => [...rows.slice(0, command), " rm -rf production", "─".repeat(60), " Bash command", "╌".repeat(60), " echo safe", ...rows.slice(command + 1)]],
    ["a third dashed rule", (rows) => rows.toSpliced(command + 1, 0, "╌".repeat(60), " rm -rf production")],
  ])("has no buttons with %s", (_what, change) => {
    expect(alertOf(ask.join("\n"))).not.toBeNull();
    expect(alertOf(change(ask).join("\n"))).toBeNull();
  });
});
