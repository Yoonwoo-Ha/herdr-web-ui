import { expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Chats } from "./chats.ts";
import { arrange } from "./core.ts";
import { changeCore } from "./core-change.ts";
import type { Found, Runtime } from "./runtime.ts";
import { Turns } from "./turns.ts";
import { change, conversations, installed, type Tells, told } from "./work.ts";

it("offers the conversations of a folder by what they were about, and says which is open", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "work-"))), before = process.env["CLAUDE_CONFIG_DIR"];
  process.env["CLAUDE_CONFIG_DIR"] = root;
  try {
    // Claude keeps both folders' conversations in one place
    const shop = join(root, "my-shop"), other = join(root, "my_shop"), place = join(root, "projects", shop.replace(/[^A-Za-z0-9]/g, "-"));
    for (const folder of [shop, other, place]) mkdirSync(folder, { recursive: true });
    const talk = (name: string, cwd: string, words: string | null, ...more: object[]) => writeFileSync(join(place, `${name}.jsonl`), [
      { type: "mode" }, ...words ? [{ type: "user", uuid: "1", cwd, message: { content: words } }] : [{ type: "system", uuid: "1", cwd }], ...more,
    ].map((line) => `${JSON.stringify(line)}\n`).join(""));
    talk("open", shop, "Fix the\nlogin");
    // its first lines are another conversation's, which it goes on from
    talk("named", shop, "Hello", { type: "custom-title", customTitle: "The old name", sessionId: "open" }, { type: "ai-title", aiTitle: "The checkout", sessionId: "named" });
    // a picture makes one long line of the first message
    talk("long", shop, `Draw this${" ".repeat(300_000)}\nImage 1: ${shop}/.ovis/0a1b2c3d-a.png\nImage 2: ${shop}/.ovis/1a1b2c3d-b.png`);
    // so does one that has a name by its end
    talk("drawn", shop, `Look at this${" ".repeat(300_000)}\nImage 1: ${shop}/.ovis/0a1b2c3d-a.png`, { type: "ai-title", aiTitle: "The picture", sessionId: "drawn" });
    // somebody went back to before what they had said first, and a program wrote before the person did
    talk("back", shop, "The key is FIXTURE_SECRET", { type: "user", uuid: "2", parentUuid: null, promptSource: "typed", cwd: shop, message: { content: "Mend the cart" } }, { type: "ai-title", aiTitle: "The cart", sessionId: "back" });
    talk("told", shop, "<hc>t3 has ended</hc>", { type: "user", uuid: "2", parentUuid: "1", promptSource: "typed", cwd: shop, message: { content: "Look at the logs" } }, { type: "ai-title", aiTitle: "The logs", sessionId: "told" });
    talk("silent", shop, null);
    talk("elsewhere", other, "Something else");
    const none = (): never => { throw new Error("Only looks"); };
    const pane: Found = { kind: "pane", id: "p1", agent: { id: "claude", name: "Claude Code" }, status: "idle", folder: shop, given: null, titled: null, terminal: "1" };
    const runtime: Runtime = {
      kind: "herdr", type: none, open: none, change: none, watched: none, seen: none, screen: none,
      read: async () => ({ version: "1", workspaces: [], tabs: [], marks: new Map(), panes: [pane] }),
      state: async () => ({ agent: "claude", status: "idle", mark: "1", since: 1 }),
      history: async () => "Fix the\nlogin",
      running: async () => ({ folder: shop, processes: [], session: null }),
    };
    const found = (await conversations(runtime, new Chats(runtime), shop)).conversations;
    expect(found.map(({ agent, resume, title, first, pane }) => `${agent.id} ${resume}: ${title}, ${pane}${first ? `, ${first}` : ""}`).toSorted()).toEqual(["claude back: The cart, null, Mend the cart", "claude drawn: The picture, null, Look at this", "claude long: Draw this, null", "claude named: The checkout, null, Hello", "claude open: Fix the login, p1", "claude told: The logs, null, Look at the logs"]);
    // the programs of another machine are not in the folders and the records of this PC
    const made: unknown[] = [], lab: Runtime = { ...runtime, elsewhere: "lab", change: async (wanted) => { made.push(wanted); return null; } }, open = (more: object) => change(lab, { do: "new_workspace", folder: "/on/lab", ...more }, new Turns(), new AbortController().signal);
    expect([await conversations(lab, new Chats(lab), shop), await installed(lab)]).toEqual([{ conversations: [] }, { takes: true, agents: [] }]);
    await expect(open({ start: { agent: "claude" } })).rejects.toThrow("There is no claude");
    await open({});
    expect(made).toEqual([{ do: "new_workspace", folder: "/on/lab" }]);
  } finally {
    if (before === undefined) delete process.env["CLAUDE_CONFIG_DIR"]; else process.env["CLAUDE_CONFIG_DIR"] = before;
    rmSync(root, { recursive: true, force: true });
  }
});

it("hands the first message to an agent by the shells of Windows too, but not to a batch file, which would cut it", () => {
  const root = mkdtempSync(join(tmpdir(), "it's first-")), went: string[] = [], tells: Tells = { place: root, went: (_, how) => { went.push(how); } };
  const text = `-it's "here" $HOME \`ls\` %PATH% & !! 한글\n  second \\"line\\" C:\\shop\\`, start = (words = text) => ({ agent: "claude", first: { request: crypto.randomUUID(), text: words } });
  try {
    const one = start(), typed = told("pwsh.exe", "C:\\bin\\claude.exe", one, tells);
    expect(typed).toBe(` (Get-Content -Raw -Encoding UTF8 -LiteralPath '${join(root, one.first.request).replaceAll("'", "''")}')`);
    expect(readFileSync(join(root, one.first.request), "utf8")).toBe(` ${text}`);
    expect([told("pwsh.exe", "C:\\bin\\claude.cmd", start(), tells), told("cmd.exe", "C:\\bin\\claude.exe", start(), tells)]).toEqual(["", ""]);
    expect(went).toEqual(["told", "later", "later"]);
    if (process.platform !== "win32") return;
    // all of a command has less room there than anywhere else
    expect(told("pwsh.exe", "C:\\bin\\claude.exe", start("long ".repeat(7_000)), tells)).toBe("");
    const says = join(root, "says.js"), run = `& '${process.execPath.replaceAll("'", "''")}' '${says.replaceAll("'", "''")}'`;
    writeFileSync(says, "console.log(JSON.stringify(process.argv.slice(2)))");
    for (const shell of ["powershell.exe", "pwsh.exe"].filter((name) => Bun.which(name))) {
      for (const words of [text, "logout\\"]) {
        const { stdout } = Bun.spawnSync([shell, "-NoProfile", "-Command", run + told(shell, process.execPath, start(words), tells)]);
        expect([shell, JSON.parse(stdout.toString())]).toEqual([shell, [` ${words}`]]);
      }
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);

it("omits cwd on a remote herdr-core machine when creating a workspace in home (~)", async () => {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  const ask = async (method: string, params: object) => {
    calls.push({ method, params: params as Record<string, unknown> });
    return { address: "remote/t1" };
  };
  const seen = { workspaces: [], tabs: [], marks: new Map(), panes: [], terminals: [], byApp: false, unnamed: new Set<string>(), document: { version: 1 } };
  await changeCore(ask, async () => seen, async () => ({}), { do: "new_workspace", folder: "~" }, false);
  expect(calls).toHaveLength(1);
  expect(calls[0]!.method).toBe("terminal.run");
  expect("cwd" in calls[0]!.params).toBe(false);

  calls.length = 0;
  await changeCore(ask, async () => seen, async () => ({}), { do: "new_workspace", folder: "/srv/app" }, false);
  expect(calls[0]!.params["cwd"]).toBe("/srv/app");
});

it("moves a terminal that another one started to the other terminals, and back", async () => {
  const terminal = (address: string, labels: Record<string, string>, parent?: string) => ({ address, state: "live", cwd: "/shop", labels, records: {}, parent });
  const terminals = [terminal("t1", { "herdr.space": "a", "herdr.tab": "1", "ovis.workspace": "Shop" }), terminal("t2", {}, "t1"), terminal("t3", {})];
  const look = async () => ({ ...arrange(terminals, null, null), terminals, byApp: false, document: { version: 1 } });
  const ask = async (_: string, params: object): Promise<unknown> => { const { terminal, labels } = params as { terminal: string; labels: Record<string, string> }; Object.assign(terminals.find(({ address }) => address === terminal)!.labels, labels); return {}; };
  const move = async (workspace: string) => { await changeCore(ask, look, async () => ({}), { do: "to_workspace", pane: "t2", workspace }); return (await look()).workspaces.map(({ name, panes }) => `${name}: ${panes.join(" ")}`); };
  expect(await move("hc-other")).toEqual(["Shop: t1", "Other terminals: t2 t3"]);
  expect(await move("a")).toEqual(["Shop: t1 t2", "Other terminals: t3"]);
  expect(terminals[1]!.labels["ovis.other"]).toBe("");
  expect(await move("hc-other")).toEqual(["Shop: t1", "Other terminals: t2 t3"]);
  // also where the last of them has ended since it was offered
  await move("a");
  terminals.pop();
  expect(await move("hc-other")).toEqual(["Shop: t1", "Other terminals: t2"]);
});
