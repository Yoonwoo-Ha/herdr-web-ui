import { describe, expect, it } from "bun:test";

import { mainHelp, parseCommand, type CliContext } from "./plugin-cli.ts";

const ON: CliContext = { tui: true };
const OFF: CliContext = { tui: false };

describe("the public names", () => {
  it.each([
    [["login"], "link", []],
    [["add"], "link", []],
    [["login", "--no-browser", "--google"], "link", ["--no-browser", "--google"]],
    [["login", "--account", "acct_1234567890ab"], "link", ["--account", "acct_1234567890ab"]],
    [["login", "--device-auth"], "link", ["--device-auth"]],
    [["pair", "--relay"], "pair", ["--relay"]],
    [["pair"], "pair", []],
    [["logout"], "logout", []],
    [["phone-setup"], "phone-setup", []],
    [["tui", "--session", "work"], "tui", ["--session", "work"]],
    [["status", "--json"], "status", ["--json"]],
    [["skill"], "skill", []],
    [["skill", "install"], "skill", ["install"]],
    [["skill", "status", "--json"], "skill", ["status", "--json"]],
  ] as const)("%j runs %s %j", (words, command, args) => {
    expect(parseCommand(words, ON)).toEqual({ kind: "run", command, args });
  });

  it.each(["start", "stop", "status", "phone"] as const)("%s keeps its name", (word) => {
    expect(parseCommand([word], ON)).toEqual({ kind: "run", command: word, args: [] });
  });
});

describe("help and version", () => {
  it.each(["--help", "-h", "help"])("%s is the help on stdout", (word) => {
    expect(parseCommand([word], ON)).toEqual({ kind: "help", text: mainHelp(ON) });
  });

  it.each(["--version", "-V", "version"])("%s is the version", (word) => {
    expect(parseCommand([word], ON)).toEqual({ kind: "version" });
  });

  it.each(["stop", "start", "pair", "phone", "login", "logout", "tui", "skill"])("%s --help comes before it runs", (word) => {
    const parsed = parseCommand([word, "--help"], ON);
    expect(parsed.kind).toBe("help");
    expect(parseCommand([word, "-h"], ON)).toEqual(parsed);
    expect(parseCommand(["help", word], ON)).toEqual(parsed);
    expect(parsed.kind === "help" && parsed.text.startsWith(`Usage: ovis ${word}`)).toBe(true);
  });

  it("hides the old spellings, and tui where it cannot run", () => {
    const help = mainHelp(OFF);
    for (const hidden of ["  link ", "phone-setup", "approve", "--approve", "--code", "--qr", "--print", "  tui ", "recover", "confirm", "  join "]) expect(help).not.toContain(hidden);
    expect(mainHelp(ON)).toContain("  tui ");
    expect(mainHelp(ON)).toContain("  login      Add this PC to your Ovis account (also: add)\n  logout     Take this PC out of its Ovis account\n");
    const loginHelp = parseCommand(["login", "--help"], ON);
    expect(loginHelp.kind).toBe("help");
    if (loginHelp.kind === "help") {
      for (const removed of ["--qr", "--print", "--approve", "--code"]) expect(loginHelp.text).not.toContain(removed);
    }
  });
});

describe("what is refused", () => {
  it.each([
    [["login", "--approve"], "ovis login: unknown flag --approve"],
    [["login", "--qr"], "ovis login: unknown flag --qr"],
    [["login", "--print"], "ovis login: unknown flag --print"],
    [["link", "--code"], "ovis link: unknown flag --code"],
    [["pair", "--approve"], "ovis pair: unknown flag --approve"],
    [["stop", "--force"], "ovis stop: unknown flag --force"],
    [["status", "now"], "ovis status: unexpected argument now"],
  ])("%j exits 2 without running", (words, line) => {
    const parsed = parseCommand(words, ON);
    expect(parsed.kind).toBe("bad");
    expect(parsed.kind === "bad" && parsed.text.split("\n")[0]).toBe(line);
  });

  it("an unknown word is left to the release the app updated to", () => {
    expect(parseCommand(["a-later-command", "--x"], ON)).toEqual({ kind: "unknown", word: "a-later-command" });
  });

  it.each(["approve", "recover", "confirm"])("%s is no longer a command", (word) => {
    expect(parseCommand([word], ON)).toEqual({ kind: "unknown", word });
    expect(parseCommand(["help", word], ON)).toEqual({ kind: "help", text: mainHelp(ON) });
  });
});
