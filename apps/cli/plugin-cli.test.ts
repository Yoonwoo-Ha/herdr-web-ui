import { describe, expect, it } from "bun:test";

import { mainHelp, parseCommand } from "./plugin-cli.ts";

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
    [["status", "--json"], "status", ["--json"]],
    [["browser", "update", "--json"], "browser", ["update", "--json"]],
    [["skill"], "skill", []],
    [["skill", "install"], "skill", ["install"]],
    [["skill", "status", "--json"], "skill", ["status", "--json"]],
  ] as const)("%j runs %s %j", (words, command, args) => {
    expect(parseCommand(words)).toEqual({ kind: "run", command, args });
  });

  it.each(["start", "stop", "status", "phone"] as const)("%s keeps its name", (word) => {
    expect(parseCommand([word])).toEqual({ kind: "run", command: word, args: [] });
  });
});

describe("help and version", () => {
  it.each(["--help", "-h", "help"])("%s is the help on stdout", (word) => {
    expect(parseCommand([word])).toEqual({ kind: "help", text: mainHelp() });
  });

  it.each(["--version", "-V", "version"])("%s is the version", (word) => {
    expect(parseCommand([word])).toEqual({ kind: "version" });
  });

  it.each(["stop", "start", "pair", "phone", "login", "logout", "skill", "browser"])("%s --help comes before it runs", (word) => {
    const parsed = parseCommand([word, "--help"]);
    expect(parsed.kind).toBe("help");
    expect(parseCommand([word, "-h"])).toEqual(parsed);
    expect(parseCommand(["help", word])).toEqual(parsed);
    expect(parsed.kind === "help" && parsed.text.startsWith(`Usage: ovis ${word}`)).toBe(true);
  });

  it("hides the old spellings", () => {
    const help = mainHelp();
    for (const hidden of ["  link ", "phone-setup", "approve", "--approve", "--code", "--qr", "--print", "recover", "confirm", "  join "]) expect(help).not.toContain(hidden);
    expect(mainHelp()).toContain("  login      Add this PC to your Ovis account (also: add)\n  logout     Take this PC out of its Ovis account\n");
    const loginHelp = parseCommand(["login", "--help"]);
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
    const parsed = parseCommand(words);
    expect(parsed.kind).toBe("bad");
    expect(parsed.kind === "bad" && parsed.text.split("\n")[0]).toBe(line);
  });

  it("an unknown word is left to the release the app updated to", () => {
    expect(parseCommand(["a-later-command", "--x"])).toEqual({ kind: "unknown", word: "a-later-command" });
  });

  it.each(["approve", "recover", "confirm"])("%s is no longer a command", (word) => {
    expect(parseCommand([word])).toEqual({ kind: "unknown", word });
    expect(parseCommand(["help", word])).toEqual({ kind: "help", text: mainHelp() });
  });
});
