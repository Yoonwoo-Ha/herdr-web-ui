import { afterAll, expect, it, spyOn } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { Files, Refused } from "../../../../packages/api/files.ts";
import { fc } from "../../../../packages/protocol/property.test-helpers.ts";
import { FileSafetyError, openVerifiedAbsolute } from "./fs-safety.ts";

const root = realpathSync(mkdtempSync(join(os.tmpdir(), "sign-ins-"))), WINDOWS = process.platform === "win32", at = spyOn(os, "homedir").mockReturnValue(root);
afterAll(() => { at.mockRestore(); rmSync(root, { recursive: true, force: true }); });

/** Where the programs that Ovis works with keep a sign-in in the person's own folder. `*` is what somebody calls one of several accounts, or nothing. */
const SIGN_INS = [
  ".codex*/auth.json", ".claude*/.credentials.json", ".config/codex/auth.json", ".omo/agent/auth.json", ".senpi/agent/auth.json", ".pi/agent/auth.json", ".grok/auth.json", ".hermes/auth.json", ".hermes/profiles/work/auth.json",
  ".local/share/opencode/auth.json", ".local/share/devin/credentials.toml", ".kimi-code*/credentials/kimi-code.json", ".kimi-code/credentials/kimi-code-env-0123456789abcdef.json", ".dsh/.credentials.yaml", ".dsh/deepseek-api-key",
  ".gemini/oauth_creds.json", ".gemini/gemini-credentials.json", ".gemini/antigravity-cli/antigravity-oauth-token", ".config/gh/hosts.yml", ".config/github-copilot/apps.json", ".config/github-copilot/hosts.json",
];
/** One of them, the copy of it that a program or a person put beside it, and the letters in which the disk has it. */
const signIn = fc.record({ path: fc.constantFrom(...SIGN_INS), account: fc.oneof(fc.constant(""), fc.stringMatching(/^[-_.][a-z\d]{1,8}$/)), copy: fc.constantFrom("", "", "", ".bak", "~", ".old", ".bak-20261102-work"), loud: fc.constantFrom(false, false, false, true) })
  .map(({ path, account, copy, loud }) => { const all = path.replace("*", account) + copy; return loud ? all.toUpperCase() : all; });
/** How whoever asks writes it: an agent, a repository or a page may name any path, by links of its own too. */
const WAYS = ["whole", "home", "from the project", "with a detour", "a link", "a linked folder"] as const, way = fc.constantFrom(...WAYS.slice(0, WINDOWS ? 4 : 6));
const how = fc.constantFrom({}, { download: true }, { range: "bytes=0-3" }, { anyLetters: true });

it("opens no sign-in of any account in either viewer, however its path is written and whatever part is asked for, and in a project any file of such a name (#8987)", async () => {
  let runs = 0;
  await fc.assert(fc.asyncProperty(signIn, way, how, async (path, way, how) => {
    const file = join(root, path), shop = join(root, `shop${++runs}`), put = (path: string): void => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, '{"token":"mine"}'); };
    put(file);
    mkdirSync(shop);
    try {
      if (way === "a link") symlinkSync(file, join(shop, "notes.md"));
      if (way === "a linked folder") symlinkSync(dirname(file), join(shop, "docs"));
      const written = { whole: file, home: `~/${path}`, "from the project": relative(shop, file), "with a detour": `./x/../${relative(shop, file)}`, "a link": "notes.md", "a linked folder": `docs/${basename(file)}` }[way], files = new Files([]);
      const why = (work: Promise<Response>): Promise<unknown> => work.then((answer) => answer.text(), (error: unknown) => error instanceof Refused ? error.code : error);
      expect([await why(files.read(written, shop, how)), await why(files.page(written, shop))]).toEqual(["secret", "secret"]);
      await expect(files.handed(written, shop)).rejects.toThrow(Refused);
      // the viewer of the earlier screens takes a whole path
      for (const one of way.startsWith("a link") ? [file, join(shop, written)] : [file]) {
        let opened: ReturnType<typeof openVerifiedAbsolute> = null, said: unknown;
        try { opened = openVerifiedAbsolute(one, "file", { homeDir: root }); } catch (error) { said = error; }
        opened?.handle.close();
        expect([opened === null, said instanceof FileSafetyError]).toEqual([true, true]);
      }
      // what is called so beside the work itself is the work, but for the names that only a program gives
      const last = basename(file), other = join(shop, "src", last);
      put(other);
      expect(await why(files.read(other, shop))).toBe(/^(?:auth|hosts|apps|kimi-code|credentials)[.-]/i.test(last) ? '{"token":"mine"}' : "secret");
    } finally { rmSync(shop, { recursive: true }); rmSync(file); }
  }), { numRuns: 120, examples: [
    [".codex-work/auth.json", "home", {}], [".claude-work/.credentials.json", "whole", {}], [".omo/agent/auth.json", "from the project", { download: true }], [".gemini/oauth_creds.json", "home", { range: "bytes=0-3" }], [".hermes/auth.json", "with a detour", {}],
  ] });
}, 60_000);
