import { homedir } from "node:os";
import { delimiter, isAbsolute } from "node:path";
import { inLoginSession } from "../../../../packages/agents/keychain.ts";
import { AGENT_CATALOG, catalogPlatform } from "../../../../packages/protocol/agent-catalog.ts";
import { AgentDetector, captureAgentCommand, catalogLocator, defaultLoginProbe } from "../../panes/agent-catalog-detect.ts";
import { MAX_READ_BYTES, type KeychainRead, type UsageContext, readCapped } from "./usage-read.ts";

const COMMAND_TIMEOUT_MS = 5_000;

/** Keychain services whose read hung (an access prompt nobody answered): not asked again. */
const promptedServices = new Set<string>();

async function readKeychain(service: string, account?: string): Promise<KeychainRead> {
  // the macOS keychain only: no provider reads a keychain anywhere else
  if (process.platform !== "darwin") return { status: "missing" };
  if (promptedServices.has(service)) return { status: "locked" };
  const query = ["find-generic-password", "-s", service, ...(account ? ["-a", account] : []), "-w"];
  const child = Bun.spawn(["security", ...query], { stdin: "ignore", stdout: "pipe", stderr: "ignore" });
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; child.kill(); }, COMMAND_TIMEOUT_MS);
  try {
    const output = await readCapped(child.stdout);
    if (output === null) child.kill();
    const code = await child.exited;
    // the command is over: its timer must not fire during the login-session read below and pass for a prompt
    clearTimeout(timer);
    if (output === null) return { status: "missing" };
    if (code === 0) return { status: "found", value: output.trim() };
    // 44: errSecItemNotFound. Anything else found an item it could not read (36: a locked keychain).
    if (code === 44 && !timedOut) return { status: "missing" };
    // 36 without a prompt: this server runs outside the login (Aqua) session - started over SSH or by a
    // detached multiplexer - where the login keychain refuses any read. Ask from the login session instead.
    if (code === 36 && !timedOut) {
      const gui = await inLoginSession(["/usr/bin/security", ...query]);
      if (gui !== null && gui !== "silent") return { status: "found", value: gui.line };
    }
    if (timedOut) promptedServices.add(service);
    return { status: "locked" };
  } catch {
    return { status: "missing" };
  } finally {
    clearTimeout(timer);
  }
}

export async function runCommand(argv: string[], timeoutMs = COMMAND_TIMEOUT_MS): Promise<string | null> {
  if (!Bun.which(argv[0]!)) return null;
  try {
    const child = Bun.spawn(argv, { stdin: "ignore", stdout: "pipe", stderr: "ignore" });
    const timer = setTimeout(() => child.kill(), timeoutMs);
    try {
      const output = await readCapped(child.stdout);
      if (output === null) child.kill();
      const code = await child.exited;
      return code === 0 && output !== null ? output.trim() : null;
    } finally { clearTimeout(timer); }
  } catch {
    return null;
  }
}

export function systemUsageContext(detector = new AgentDetector({ locate: catalogLocator({ probe: defaultLoginProbe() }) })): UsageContext {
  const platform = catalogPlatform(process.platform);
  const find = async (command: string): Promise<{ executable: string; path: string } | null> => {
    // Only look beyond the service PATH for known CLIs. Several unrelated programs are called `agent`.
    const entry = AGENT_CATALOG.find(({ detect }) => detect.binaries.includes(command));
    if (entry === undefined && command !== "cursor-agent") return null;
    const executable = await detector.executable(command, platform === null ? [] : entry?.detect.install_dirs?.[platform] ?? [], platform);
    return executable === null || !isAbsolute(executable) ? null : { executable, path: detector.commandPath(executable).split(delimiter).filter(isAbsolute).join(delimiter) };
  };
  return {
    home: homedir(),
    env: process.env,
    platform: process.platform,
    fetch: (url, init) => fetch(url, init),
    keychain: readKeychain,
    async run(argv, timeoutMs = COMMAND_TIMEOUT_MS, signal) {
      if (argv[0] !== "agy") return runCommand(argv, timeoutMs);
      const found = await find("agy");
      if (found === null || signal?.aborted) return null;
      const { stdout, exitCode, timedOut } = await captureAgentCommand(found.executable, argv.slice(1), { timeoutMs, path: found.path, signal, stdoutBytes: MAX_READ_BYTES + 1 });
      return !timedOut && exitCode === 0 && Buffer.byteLength(stdout) <= MAX_READ_BYTES ? stdout.trim() : null;
    },
    has: (command) => Bun.which(command) !== null,
    find,
    now: Date.now,
  };
}
