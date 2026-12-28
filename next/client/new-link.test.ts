import { afterAll, expect, it } from "bun:test";

const stood = Object.getOwnPropertyDescriptor(globalThis, "location");
Object.assign(globalThis, { window: globalThis.window ?? globalThis, matchMedia: globalThis.matchMedia ?? (() => ({ matches: false })), localStorage: globalThis.localStorage ?? { getItem: () => null, setItem: () => {}, removeItem: () => {} } });
if (!stood) {
  Object.defineProperty(globalThis, "location", { configurable: true, writable: true, value: new URL("http://localhost/") });
  afterAll(() => { Reflect.deleteProperty(globalThis, "location"); });
}
const { linkedIn, saidBy } = await import("./new-link.ts");

const says = (said: Record<string, string>) => linkedIn(`https://pc.example/new?${new URLSearchParams(said)}`), folder = (cwd: string): string | undefined => says({ cwd })?.folder;

it("takes from a link what a person could have typed, and says that it left something out", () => {
  expect(says({ cwd: "/home/ben/Locally", name: "VOR-12", agent: "claude", first: "Fix it\r\nand test" })).toEqual({ folder: "/home/ben/Locally", name: "VOR-12", agent: "claude", first: "Fix it\nand test", left: false });
  expect(says({ agent: "shell" })).toEqual({ agent: "", left: false });
  expect(says({ agent: "rm -rf /" })).toEqual({ left: true });
  expect(says({ name: "x".repeat(300) })).toEqual({ name: "x".repeat(80), left: true });
  expect(says({ first: "x".repeat(1_000_000) })).toEqual({ left: true });
  for (const link of [{ cwd: "/srv", name: "Fix", agent: "shell", first: "Go" }, { agent: "codex" }]) expect(saidBy(says(link)!)).toEqual(link as Record<string, string>);
  expect([says({}), says({ settings: "usage" })]).toEqual([null, null]);
  expect(linkedIn("https://pc.example/new?name=One&name=Two")).toEqual({ name: "One", left: true });
});

it("takes no folder of another host, however it is written, nor one from nowhere", () => {
  for (const share of ["//host/share/repo", "\\\\host\\share\\repo", "/\\host/share", "~///host/share", "~/\\\\host\\share", "//wsl$.evil/share", "//wsl/share", "///wsl$/Ubuntu", "\\\\?\\UNC\\wsl$\\Ubuntu", "src", "../a", "/a\nb", "/a\u202eb"]) expect([share, folder(share)]).toEqual([share, undefined]);
  for (const own of ["//wsl$/Ubuntu/home/me", "\\\\wsl.localhost\\Ubuntu\\home", "~", "~/notes", "~//notes", "/srv//app", "C:\\work", "/home/me/\ud55c\uae00"]) expect([own, folder(own)]).toEqual([own, own]);
});

it("shows all that it takes, and says where it left out a sign that is hidden or turns the words round", () => {
  const hidden = "\u202e\u200b\u{e0041}";
  expect(says({ first: `Fix${hidden} it\u0007`, name: `a${hidden}\nb` })).toEqual({ first: "Fix it", name: "a b", left: true });
  expect([says({ name: "a\u200bb" }), says({ first: "a\u0007" })].map((one) => one?.left)).toEqual([true, true]);
  // a family is one picture of several
  expect(says({ first: "\u{1f468}\u200d\u{1f467}" })?.first).toBe("\u{1f468}\u200d\u{1f467}");
});
