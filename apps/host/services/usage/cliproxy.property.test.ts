import { afterAll, afterEach, beforeEach, expect, it, type Mock, spyOn } from "bun:test";
import * as fs from "node:fs";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENTS } from "../../../../packages/agents/index.ts";
import { Limits } from "../../../../packages/api/limits.ts";
import { fc } from "../../../../packages/protocol/property.test-helpers.ts";
import { createServer } from "../../index.ts";
import { privateStateFs } from "../../platform/private-state.ts";
import { startFakeCLIProxy } from "./cliproxy.fake.ts";
import { CLIProxyService } from "./cliproxy.ts";

/** Somebody's account as the Hub has it now: all of it may be another by and by. */
interface Account { agent: "claude" | "codex"; file: string; index: string; email: string | null; workspace: string | null }
type Who = 0 | 1 | 2 | 3;
/** What happens between two looks at the limits. `takes`: an account gets the place in the Hub that the one before it had first; `follows`: its file name. */
type Step = { does: "renames" | "moves" | "emails" | "takes" | "follows" | "hides" | "shows"; who: Who } | { does: "settings" | "restarts" } | { does: "damages"; leaves: string };

const root = mkdtempSync(join(tmpdir(), "hub-"));
const CLAUDE = { five_hour: { utilization: 25 } }, CODEX = { rate_limit: { primary_window: { used_percent: 40, limit_window_seconds: 18_000 } } };
let hub: Mock<typeof fetch>, clock: Mock<typeof Date.now>, spies: { mockRestore(): void }[];
beforeEach(() => {
  [hub, clock] = [spyOn(globalThis, "fetch"), spyOn(Date, "now")];
  // nobody is signed in to anything on this PC itself, and no disk is waited for
  spies = [hub, clock, spyOn(console, "warn").mockImplementation(() => {}), ...[fs, privateStateFs].map((disk) => spyOn(disk, "fsyncSync").mockImplementation(() => {})), ...AGENTS.flatMap(({ limits }) => limits ? [spyOn(limits, "accounts").mockImplementation(async () => [])] : [])];
});
afterEach(() => { for (const spy of spies) spy.mockRestore(); });
afterAll(() => { rmSync(root, { recursive: true, force: true }); });

const who = fc.constantFrom<Who>(0, 1, 2, 3);
const step: fc.Arbitrary<Step> = fc.oneof(
  { weight: 6, arbitrary: fc.record({ does: fc.constantFrom("renames", "moves", "emails", "takes", "follows"), who }) as fc.Arbitrary<Step> },
  { weight: 3, arbitrary: fc.record({ does: fc.constantFrom("hides", "hides", "shows"), who }) as fc.Arbitrary<Step> },
  { weight: 2, arbitrary: fc.constantFrom<Step>({ does: "restarts" }, { does: "settings" }) },
  { weight: 1, arbitrary: fc.constantFrom("", "{broken", "[]").map((leaves): Step => ({ does: "damages", leaves })) },
);

it("keeps a hidden account of the Hub hidden wherever it goes there, and shows and reads each other one (#3445, #3451)", async () => {
  await fc.assert(fc.asyncProperty(fc.array(step, { maxLength: 8 }), async (steps) => {
    const folder = mkdtempSync(join(root, "state-")), hidden = new Set<string>();
    let n = 0, now = Date.UTC(2027, 0, 1), asked: string[] = [];
    const fresh = (what: string): string => `${what}-${++n}`;
    const all: Account[] = [
      { agent: "claude", file: "a.json", index: "a", email: "a@example.com", workspace: null }, { agent: "claude", file: "b.json", index: "b", email: "b@example.com", workspace: null },
      { agent: "codex", file: "c.json", index: "c", email: null, workspace: "team-c" }, { agent: "codex", file: "d.json", index: "d", email: "d@example.com", workspace: "team-d" },
    ];
    const first = all.map(({ file, index }) => ({ file, index })), keyOf = ({ agent, file }: Account): string => `${agent}:cliproxy:${file}`, called = ({ email, file }: Account): string => email ?? file;
    /** What tells an account from the next one, whatever its file is called. */
    const marksOf = ({ agent, index, email, workspace }: Account): string[] => [`${agent} ${index}`, ...email ? [email] : [], ...workspace ? [`${email} ${workspace}`] : []];
    /** Of each that is hidden, all that it was known by since. */
    const known = new Map<Account, Set<string>>(), isEmailed = new Set<Account>();
    clock.mockImplementation(() => now);
    hub.mockImplementation((async (url: string, { body }: { body?: string }) => {
      if (url.endsWith("/credentials")) return Response.json({ files: all.map(({ agent, file, index, email, workspace }) => ({ provider: agent, name: file, auth_index: index, ...email && { email }, ...workspace && { id_token: { chatgpt_account_id: workspace } } })) });
      const { auth_index: index } = JSON.parse(body!) as { auth_index: string };
      asked.push(index);
      return Response.json({ status_code: 200, body: JSON.stringify(all.find((one) => one.index === index)?.agent === "claude" ? CLAUDE : CODEX) });
    }) as typeof fetch);
    writeFileSync(join(folder, "cliproxy.json"), JSON.stringify({ url: "http://hub", management_key: "key" }));
    const begin = () => { const service = new CLIProxyService(folder); service.skipAccounts(() => hidden); return { service, limits: new Limits(folder, () => hidden, () => [], (hub, files) => service.listedElsewhere(hub, files)) }; };
    let { service, limits } = begin(), isLost = false;
    // Settings → Accounts, where somebody sees them all and hides one
    const settings = async (): Promise<void> => { service.invalidate(); await service.report(false, new Set(hidden)); };
    const look = async (): Promise<void> => {
      now += 6 * 60_000;
      asked = [];
      const listed = (await limits.whole()).map(({ account }) => account);
      for (const [one, marks] of known) for (const mark of marksOf(one)) marks.add(mark);
      for (const one of all) {
        if (known.has(one)) expect({ [called(one)]: "hidden", listed: listed.includes(called(one)), asked: asked.includes(one.index) }).toEqual({ [called(one)]: "hidden", listed: false, asked: false });
        // one that is where a hidden one was may be that one, as far as anybody can tell
        else if (!isLost && !hidden.has(keyOf(one)) && !marksOf(one).some((mark) => [...known.values()].some((marks) => marks.has(mark)))) expect({ [called(one)]: "shown", listed: listed.includes(called(one)), asked: asked.includes(one.index) }).toEqual({ [called(one)]: "shown", listed: true, asked: true });
      }
    };
    await look();
    for (const step of steps) {
      const one = "who" in step ? all[step.who]! : all[0]!;
      switch (step.does) {
        case "renames": one.file = `${fresh("file")}.json`; break;
        // with another address, and in another place after that, nothing says any more who it was
        case "moves": if (!isEmailed.has(one)) Object.assign(one, { file: `${fresh("file")}.json`, index: fresh("index") }); break;
        case "emails": if (one.email) { one.email = `${fresh("mail")}@example.com`; if (known.has(one)) isEmailed.add(one); } break;
        case "takes": case "follows": {
          const before = first[(step.who + 3) % 4]!, [takes, has] = step.does === "takes" ? ["index", "file"] as const : ["file", "index"] as const;
          // with both nobody could tell it from the one before it, and where the list is lost the names are all that is left
          if (!known.has(one) && !isLost && one[has] !== before[has] && all.every((other) => other[takes] !== before[takes])) one[takes] = before[takes];
          break;
        }
        // one that has the file name of a hidden one is not shown either
        case "hides": if (!known.has(one) && !hidden.has(keyOf(one))) { await settings(); hidden.add(keyOf(one)); service.hiddenChanged(); known.set(one, new Set(marksOf(one))); } break;
        case "shows": if (known.has(one)) { await settings(); hidden.clear(); service.hiddenChanged(); known.clear(); isEmailed.clear(); isLost = false; } break;
        case "settings": await settings(); break;
        case "restarts": ({ service, limits } = begin()); break;
        case "damages":
          // the one that has it by now would be taken for the hidden one
          if (all.some((one) => hidden.has(keyOf(one)) && !known.has(one))) break;
          // only the names of the files that were hidden stand elsewhere: whose has another one by now may be anybody
          isLost ||= [...known.keys()].some((one) => !hidden.has(keyOf(one)));
          for (const one of known.keys()) known.set(one, new Set(marksOf(one)));
          isEmailed.clear();
          writeFileSync(join(folder, "cliproxy-hidden.json"), step.leaves);
          ({ service, limits } = begin());
      }
      // nobody has looked yet by the time that the next thing happens
      if (step.does !== "restarts") await look();
    }
    rmSync(folder, { recursive: true, force: true });
  }), {
    numRuns: 100,
    examples: [
      // its file and then its address changed, and Ovis was started anew with nobody at the settings
      [[{ does: "hides", who: 0 }, { does: "moves", who: 0 }, { does: "restarts" }, { does: "emails", who: 0 }]],
      // another one was for a while where the hidden one had been
      [[{ does: "hides", who: 0 }, { does: "moves", who: 0 }, { does: "takes", who: 1 }, { does: "moves", who: 1 }]],
      // another one came into its file, and was hidden there in its place
      [[{ does: "hides", who: 0 }, { does: "moves", who: 0 }, { does: "follows", who: 1 }, { does: "shows", who: 0 }, { does: "hides", who: 1 }]],
      // the list of the hidden ones was cut
      [[{ does: "hides", who: 0 }, { does: "damages", leaves: "" }]],
    ],
  });
});

it("keeps it hidden in the whole server too, which nobody has asked for its settings since", async () => {
  hub.mockRestore();
  clock.mockRestore();
  const folder = mkdtempSync(join(root, "state-")), fake = startFakeCLIProxy("key"), [account] = fake.files;
  writeFileSync(join(folder, "cliproxy.json"), JSON.stringify({ url: fake.server.url.origin, management_key: "key" }));
  const during = async (act: (address: string) => Promise<unknown>): Promise<void> => {
    const app = createServer({ port: 0, hostname: "127.0.0.1", token: "", stateDir: folder, machines: false, registerBridge: false, terminalAttach: false, sidecar: false });
    try { await act(`http://127.0.0.1:${app.port}`); } finally { await app.stop(); }
  };
  /** The accounts in the list of a page that was just opened. */
  const listed = async (address: string): Promise<string[]> => {
    expect((await fetch(`${address}/v1/limits`)).status).toBe(204);
    const reader = (await fetch(`${address}/v1/events?usage`)).body!.pipeThrough(new TextDecoderStream()).getReader();
    let said = "";
    while (!said.includes("\n\n")) said += (await reader.read()).value ?? "";
    await reader.cancel();
    return [...said.matchAll(/"kind":"limit".*?"account":"([^"]+)"/g)].map(([, name]) => name!);
  };
  try {
    await during(async (address) => {
      await fetch(`${address}/api/usage`);
      await fetch(`${address}/api/preferences`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ settings: { showUsage: true, usageHidden: ["claude:cliproxy:claude-a.json"] } }) });
      Object.assign(account!, { name: "new.json", auth_index: "m" });
      expect(await listed(address)).toEqual(["codex-b@example.test"]);
    });
    account!.email = "renamed@example.test";
    await during(async (address) => { expect(await listed(address)).toEqual(["codex-b@example.test"]); });
    expect(fake.calls.filter(({ body }) => (body as { auth_index?: string } | null)?.auth_index === "m")).toEqual([]);
  } finally { await fake.server.stop(true); }
}, 30_000);
