/**
 * Runs scripts/agent-matrix/run.ts for many agents across the Pen VMs from this PC, one run per VM at a time, through
 * ovis-remote-check (which carries this checkout's exact state, waits for the VM's slot and for its CI job to end,
 * and removes its checkout afterwards).
 *
 *   bun scripts/agent-matrix/dispatch.ts --agents claude,codex --hosts pen-cc-01,pen-cc-02 --out <dir> [--key-file <0600 env file>]
 *
 * With --key-file the model is on: the file goes to the VM over ssh's stdin into a 0700 folder of its own and is
 * removed with the run's output once the evidence is copied back to <out>/<run>/. Every copied file is then scanned
 * for the key, and the count is printed (never the key). A receipt of what was removed on the VM is written beside the
 * evidence.
 */
import { appendFileSync, closeSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: { agents: { type: "string" }, hosts: { type: "string" }, out: { type: "string" }, "key-file": { type: "string" }, only: { type: "string" }, tag: { type: "string", default: "r" } } });
if (!values.agents || !values.hosts || !values.out) throw new Error("usage: dispatch.ts --agents a,b --hosts h1,h2 --out <dir> [--key-file f] [--only s1,s2] [--tag t]");
const queue = values.agents.split(",").filter(Boolean);
const hosts = values.hosts.split(",").filter(Boolean);
const outRoot = values.out;
const keyFile = values["key-file"];
// read as run.ts reads it (surrounding quotes dropped), so the leak scan looks for the value the run hands out
const key = keyFile ? /^\s*DEEPSEEK_API_KEY\s*=(.*)$/m.exec(readFileSync(keyFile, "utf8"))?.[1]?.trim().replace(/^["']|["']$/g, "") || null : null;
if (keyFile && !key) throw new Error(`${keyFile} has no DEEPSEEK_API_KEY`);
mkdirSync(outRoot, { recursive: true });
const checkout = (await Bun.$`git rev-parse --show-toplevel`.text()).trim();
const ssh = (host: string, script: string, stdin?: Uint8Array) =>
  Bun.spawn(["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15", host, "bash", "-c", JSON.stringify(script)], { stdin: stdin ?? "ignore", stdout: "pipe", stderr: "pipe" });
const sshText = async (host: string, script: string, stdin?: Uint8Array) => {
  const child = ssh(host, script, stdin);
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { code, text: (out + err).split("\n").filter((line) => !line.includes(".zshenv")).join("\n").trim() };
};

function leaks(dir: string): number {
  if (!key) return 0;
  let found = 0;
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) found += leaks(path);
    else if (readFileSync(path).includes(key)) found++;
  }
  return found;
}

async function runOne(host: string, agent: string): Promise<void> {
  const id = `${values.tag}-${agent}-${host}-${Date.now().toString(36)}`;
  const local = join(outRoot, id);
  mkdirSync(local, { recursive: true });
  const log = (line: string) => { appendFileSync(join(local, "dispatch.log"), `${new Date().toISOString()} ${line}\n`); console.log(`[${host}] ${agent}: ${line}`); };
  const remoteOut = `am-out/${id}`;
  const remoteKey = `am-key/${id}`;
  try {
    let keyEnv: string[] = [];
    if (keyFile) {
      const put = await sshText(host, `umask 077; mkdir -p "$HOME/${remoteKey}" && cat > "$HOME/${remoteKey}/key.env" && chmod 600 "$HOME/${remoteKey}/key.env" && echo "$HOME/${remoteKey}/key.env"`, readFileSync(keyFile));
      if (put.code !== 0) throw new Error(`key copy failed: ${put.text}`);
      keyEnv = ["env", `AGENT_MATRIX_KEY_FILE=${put.text.split("\n").at(-1)}`];
    }
    const home = (await sshText(host, "echo $HOME")).text.split("\n").at(-1);
    const command = [...keyEnv, "bun", "scripts/agent-matrix/run.ts", "--agent", agent, "--out", `${home}/${remoteOut}`, ...(keyFile ? ["--model", "on"] : []), ...(values.only ? ["--only", values.only] : [])];
    log(`start ${command.filter((part) => !part.startsWith("AGENT_MATRIX_KEY_FILE")).join(" ")}`);
    const child = Bun.spawn(["ovis-remote-check", checkout, "--", ...command], { env: { ...process.env, OVIS_REMOTE_HOST: host }, stdout: "pipe", stderr: "pipe" });
    const sink = Bun.file(join(local, "remote.log")).writer();
    await Promise.all([child.stdout, child.stderr].map(async (stream) => { for await (const chunk of stream) { sink.write(chunk); sink.flush(); } }));
    const code = await child.exited;
    await sink.end();
    log(`run exited ${code}`);
    const copy = Bun.spawn(["rsync", "-a", `${host}:${remoteOut}/`, `${local}/`], { stdout: "pipe", stderr: "pipe" });
    log(`evidence copy exited ${await copy.exited}`);
  } catch (error) {
    log(`error: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    const removed = await sshText(host, `rm -rf "$HOME/${remoteOut}" "$HOME/${remoteKey}"; rmdir "$HOME/am-key" 2>/dev/null; for p in "$HOME/${remoteOut}" "$HOME/${remoteKey}"; do test -e "$p" && echo "LEFT $p" || echo "gone $p"; done; ls -d /tmp/am-* 2>/dev/null | sed 's/^/tmp-left /'`);
    log(`vm cleanup: ${removed.text.replace(/\n/g, "; ")}`);
    const leaked = leaks(local);
    log(`key scan: ${leaked} file(s) contain the key`);
  }
}

async function free(host: string): Promise<boolean> {
  const probe = Bun.spawn(["ovis-remote-check", "--probe"], { env: { ...process.env, OVIS_REMOTE_HOST: host }, stdout: "ignore", stderr: "ignore" });
  return (await probe.exited) === 0;
}

// a host taken by one of our runs, whichever dispatch.ts placed it: a file made exclusively under <out>/.hosts
const claims = join(outRoot, ".hosts");
mkdirSync(claims, { recursive: true });
function claim(host: string): boolean {
  try { closeSync(openSync(join(claims, host), "wx")); return true; } catch { return false; }
}
const unclaim = (host: string) => rmSync(join(claims, host), { force: true });

// each queued agent goes to a host of the list that runs none of ours and answers the probe (no CI job there now)
const running: Promise<void>[] = [];
// a host may stay busy with CI for hours; past this the queue left is printed, not waited on
const giveUp = Date.now() + 12 * 3600_000;
while (queue.length > 0 && Date.now() < giveUp) {
  let placed = false;
  for (const host of hosts) {
    if (!claim(host)) continue;
    if (!(await free(host))) { unclaim(host); continue; }
    const agent = queue.shift()!;
    running.push(runOne(host, agent).finally(() => unclaim(host)));
    placed = true;
    break;
  }
  if (!placed) await Bun.sleep(20_000);
}
if (queue.length > 0) console.log(`no free host within 12 h for: ${queue.join(", ")}`);
await Promise.all(running);
