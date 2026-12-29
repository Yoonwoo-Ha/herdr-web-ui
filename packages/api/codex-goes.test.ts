import { afterEach, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { until } from "./collie.fixture.ts";
import { GOES } from "./codex-goes.ts";

const goes = it.skipIf(process.platform === "win32"), made: string[] = [];
afterEach(() => { for (const one of made.splice(0)) rmSync(one, { recursive: true, force: true }); });
const SECRET = "MADE-UP-SECRET";
/** Asks a codex that answers with these lines. */
async function ask(config: string, account: string, env: Record<string, string> = {}) {
  const folder = mkdtempSync(join(tmpdir(), "goes-")), says = (id: string, result: string): string => `{"id":"${id}","result":${result}}`;
  made.push(folder);
  for (const [name, text] of [["i", says("i", "{}")], ["c", says("c", config)], ["a", says("a", account)]] as const) writeFileSync(join(folder, name), `${text}\n`);
  writeFileSync(join(folder, "codex"), `#!/bin/sh\necho $$ > "${folder}/pid"\nread -r l; cat "${folder}/i"; read -r l; read -r l; cat "${folder}/c"; read -r l; cat "${folder}/a"; ${env["HANGS"] ? 'trap "" TERM; while :; do sleep 0.1; done' : "cat > /dev/null"}\n`, { mode: 0o755 });
  const child = Bun.spawn(["perl", "-e", GOES], { env: { PATH: `${folder}${delimiter}${process.env["PATH"]}`, ...env }, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  expect(`${out}${err}`).not.toContain(SECRET);
  return { code, said: out === "" ? null : JSON.parse(out) as unknown, pid: () => Number(readFileSync(join(folder, "pid"), "utf8")) };
}
const NONE = '{"account":null,"requiresOpenaiAuth":false}', OPENAI = '{"account":null,"requiresOpenaiAuth":true}';

goes("tells the names alone of all servers of tools, however they are written, and the variable of the provider that was chosen", async () => {
  const names = ["the shop", 'a"}{b', "back\\slash", "상점", "mcp_servers", ...Array.from({ length: 300 }, (_, at) => `s${at}`)];
  const servers = Object.fromEntries(names.map((name) => [name, { args: ['}"{', "x".repeat(200)], env: { KEY: SECRET, mcp_servers: {} }, enabled: true, n: -1.5e3 }]));
  const config = JSON.stringify({ config: { desktop: { mcp_servers: { wrong: {} } }, mcp_servers: servers, model_provider: 'mi"ne', model_providers: { other: { env_key: "WRONG" }, 'mi"ne': { env_key: "MADE_UP_KEY", experimental_bearer_token: SECRET.padEnd(100_000, "\\") } } } });
  const { code, said } = await ask(config, NONE);
  expect(code).toBe(4);
  expect(said).toMatchObject({ type: "ovis", needs: "MADE_UP_KEY" });
  expect((said as { mcp: string[] }).mcp.sort()).toEqual(names.sort());
  const { code: has, said: then } = await ask(config, NONE, { MADE_UP_KEY: SECRET });
  expect([has, Object.keys(then as object)]).toEqual([0, ["type", "mcp"]]);
});

goes("tells a sign-in that is missing, and one that is there", async () => {
  expect((await ask('{"config":{"mcp_servers":null}}', OPENAI)).code).toBe(3);
  // no provider is none that is called as the end of null
  expect((await ask('{"config":{"model_provider":null,"model_providers":{"ul":{"env_key":"MADE_UP_KEY"}}}}', '{"account":{"type":"chatgpt"},"requiresOpenaiAuth":true}')).code).toBe(0);
  expect((await ask('{"config":{}}', '{"account":{"type":"chatgpt"},"requiresOpenaiAuth":true}'))).toMatchObject({ code: 0, said: { mcp: [] } });
});

goes("tells nothing of what it cannot read to its end, or does not know", async () => {
  const other = (more: string): string => `{"config":{"mcp_servers":${more}}}`;
  for (const config of [other('{"a":{},"b":{'), other(`{"a":${"[".repeat(5_000)}${"]".repeat(5_000)}}`), other('{"a":{},b:{}}'), other('{"a":{}} x'), other("[]"), other('"a"'), "[]", "{}", '{"config":{"model_provider":"m","model_providers":{"m":{"env_key":"A; rm x"}}}}']) expect([config, await ask(config, NONE)]).toMatchObject([config, { code: 5, said: null }]);
});

goes("leaves no Codex behind that does not end by itself", async () => {
  const { code, pid } = await ask('{"config":{}}', NONE, { HANGS: "1" });
  expect(code).toBe(0);
  await until(() => { try { return !process.kill(pid(), 0); } catch { return true; } });
});
