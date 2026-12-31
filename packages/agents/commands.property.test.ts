import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { fc } from "../protocol/property.test-helpers.ts";
import { beside, surroundings } from "./homes.fixture.ts";
import { agentOf } from "./index.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "menus-"))), folder = join(root, "one", "shop"), ours = surroundings(["HOME", "USERPROFILE", "PI_CODING_AGENT_DIR", "OMO_CODING_AGENT_DIR", "SENPI_CODING_AGENT_DIR", "OMP_PROFILE", "PI_PROFILE", "PI_CONFIG_DIR", "PI_CODING_AGENT_SESSION_DIR", "XDG_DATA_HOME"]);
afterAll(() => { ours.done(); rmSync(root, { recursive: true, force: true }); });

/** Every folder that one of them may keep all it has in, each with a conversation and a skill of that folder. */
const FOLDERS = [...["one", "two"].flatMap((home) => [".pi/agent", ".omo/agent", ".omp/agent", ".omp/profiles/work/agent", ".omp/profiles/home/agent", ".other/agent", ".other/profiles/work/agent"].map((at) => `${home}/${at}`)), "one/moved", "two/moved", "one/shop/near", "elsewhere"];
for (const [n, at] of FOLDERS.entries()) {
  mkdirSync(join(root, at, "sessions", "-project"), { recursive: true });
  writeFileSync(join(root, at, "sessions", "-project", `${n}.jsonl`), `${JSON.stringify({ type: "session", version: 3, id: `s${n}`, timestamp: "2026-12-30T10:00:00.000Z", cwd: folder })}\n`);
  mkdirSync(join(root, at, "skills", `of-${n}`), { recursive: true });
  writeFileSync(join(root, at, "skills", `of-${n}`, "SKILL.md"), "---\ndescription: Written here\n---\nDo it.\n");
}
// skills of the project, and of each folder above it, for whoever trusts that
for (const at of ["one/shop", "one", "two", "."]) for (const [n, own] of [".agents", ".pi"].entries()) {
  const skill = join(root, at, own, "skills", `near-${at.replace(/\W/g, "-")}-${n}`);
  mkdirSync(skill, { recursive: true });
  writeFileSync(join(skill, "SKILL.md"), "---\ndescription: Written beside it\n---\nDo it.\n");
}
for (const at of FOLDERS) writeFileSync(join(root, at, "settings.json"), JSON.stringify({ defaultProjectTrust: "always" }));
/** How such a folder is told a program, "" for the usual one. omp takes one as it stands, and Pi alone an address. */
const told = fc.constantFrom("", ...["one/moved", "elsewhere", "one/.omp/profiles/work/agent"].map((at) => join(root, at)), "near", "~/moved", pathToFileURL(join(root, "elsewhere")).href);
const profile = fc.constantFrom("", "default", "work", "home"), given = fc.record({
  HOME: fc.constantFrom("one", "two").map((name) => join(root, name)), PI_CODING_AGENT_DIR: told, OMO_CODING_AGENT_DIR: told, SENPI_CODING_AGENT_DIR: told, OMP_PROFILE: profile, PI_PROFILE: profile, PI_CONFIG_DIR: fc.constantFrom("", ".other"),
}, { requiredKeys: ["HOME"] });
const command = fc.constantFrom<string[]>([], ["--profile", "work"], ["--profile=home"], ["--profile", "default"], ["--profile", ""], ["--", "--profile", "work"]);

test.skipIf(process.platform !== "linux")("the menu of a pane has the skills of that folder which its own program keeps its conversations in, and of no other one, whatever moved that and whatever the server was given (#1229)", async () => {
  const usual = { HOME: join(root, "one") };
  await fc.assert(fc.asyncProperty(fc.constantFrom("omo", "omp", "pi"), given, command, given, async (id, given, args, server) => {
    await beside(given, async (pid) => {
      const processes = [{ pid, argv: [id, ...id === "omp" ? args : []] }], agent = agentOf(id)!, menu = async (): Promise<string[]> => (await agent.commands!(folder, processes)).map(({ name, about }) => `${name} ${about}`);
      ours.give(given);
      const own = await menu();
      // the server itself may have been given others
      ours.give(server);
      const kept = (await agent.records!.of({ folder, processes, session: null })).map((path) => basename(path, ".jsonl")), offered = await menu();
      expect([kept, offered.flatMap((one) => /^skill:of-(\d+) Written here$/.exec(one)?.[1] ?? [])]).toEqual([kept, kept]);
      expect(offered).toEqual(own);
    });
  }), { examples: [["omo", { ...usual, OMO_CODING_AGENT_DIR: join(root, "elsewhere") }, [], usual], ["omp", usual, ["--profile", "work"], usual], ["pi", { ...usual, PI_CODING_AGENT_DIR: "~/moved" }, [], usual], ["pi", usual, [], { HOME: join(root, "two") }]] });
}, 30_000);
