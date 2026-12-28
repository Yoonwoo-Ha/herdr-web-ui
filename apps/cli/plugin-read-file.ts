import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Asked, MOST_AT_ONCE, type Told } from "../../next/protocol/read-file.ts";
import { env, machineProfile, origin } from "./plugin-context.ts";
import { bridgeAnswer, health, ownerFetch, serverDoor } from "./plugin-server.ts";

/**
 * `ovis read-file` (next/protocol/read-file.ts): the Ovis of another PC runs it here, through herdr-core, as the person whose
 * herdr-core that is. No command that somebody types. It reads `/v1/files` and nothing else, and only from that person's Ovis.
 */
export async function readFileCommand(args: readonly string[]): Promise<number> {
  // by 1 the launcher says that there is no Ovis, and by 2 an older one that it does not know the word
  try { return await readFrom(JSON.parse(args[0] ?? "") as Asked); } catch (error) {
    process.stderr.write(`ovis read-file: ${error instanceof Error ? error.message : String(error)}\n`);
    return 3;
  }
}

async function readFrom({ query, range, known, skip }: Asked): Promise<number> {
  // one whose herdr is gone says that it is not well, and gives its files all the same
  if (!await health() && !machineProfile && await bridgeAnswer(origin) === "stranger") return await tell({ off: true });
  const token = env["OVIS_TOKEN"] ?? "";
  const answer = await askOwn(`/v1/files?${new URLSearchParams(query)}`, {
    headers: { "accept-encoding": "identity", ...range !== undefined && { range }, ...known !== undefined && { "if-none-match": known }, ...token !== "" && { authorization: `Bearer ${token}` } },
    redirect: "error", signal: AbortSignal.timeout(15_000),
  });
  if (answer === null) return await tell({ off: true });
  const parts: Uint8Array[] = [];
  let left = skip, size = 0;
  for await (const part of answer.body ?? []) {
    const wanted = part.subarray(Math.min(left, part.length));
    left -= part.length - wanted.length;
    parts.push(wanted);
    size += wanted.length;
    if (size > MOST_AT_ONCE) break;
  }
  return await tell({ status: answer.status, headers: Object.fromEntries(answer.headers), more: size > MOST_AT_ONCE }, Buffer.concat(parts).subarray(0, MOST_AT_ONCE));
}

async function tell(told: Told, bytes: Uint8Array = new Uint8Array()): Promise<number> {
  await new Promise<void>((resolve) => { process.stdout.write(Buffer.concat([Buffer.from(`${JSON.stringify(told)}\n`), bytes]), () => resolve()); });
  return 0;
}

/**
 * Asks the Ovis of whoever runs this, null where none answers or it is not theirs: another person of this PC may have
 * one on the same port, whose files these are not, and who is to see no token. A machine profile is asked at its own
 * socket (ownerDoor), and never at a port. Of a port the connection itself is looked at, once it stands, and the request goes over that one alone: a
 * server that took the port a moment later would get another.
 */
async function askOwn(path: string, init: RequestInit): Promise<Response | null> {
  if (machineProfile) {
    const door = serverDoor();
    // the socket of one that has crashed stands there still
    return door === null ? null : await ownerFetch(door, `http://localhost${path}`, init).catch((error: unknown) => { if (init.signal?.aborted) throw error; return null; });
  }
  const { hostname, port } = new URL(origin), there = connect({ host: hostname.replace(/^\[|\]$/g, ""), port: Number(port || 80) });
  try { await once(there, "connect", { signal: AbortSignal.timeout(5_000) }); } catch { there.destroy(); return null; }
  if (!await isOwn(there.remotePort!, there.localPort!)) { there.destroy(); return null; }
  // `fetch` takes no connection that stands already, but a socket: this one leads to it, in a folder that nobody else may enter
  const folder = mkdtempSync(join(tmpdir(), "ovis-")), socket = join(folder, "s"), leads = createServer((one) => {
    leads.close();
    for (const [end, other] of [[one, there], [there, one]] as const) end.on("error", () => other.destroy());
    one.pipe(there).pipe(one);
  });
  try {
    await once(leads.listen(socket), "listening");
    return await fetch(`${origin}${path}`, { ...init, unix: socket });
  } finally { rmSync(folder, { recursive: true, force: true }); }
}

/** Whether the other end of this connection to `port` is a program of whoever runs this. The system may know that a moment after the connection stands. */
async function isOwn(port: number, from: number): Promise<boolean> {
  if (process.platform === "win32") throw new Error("whose server it is cannot be told on Windows");
  for (let tries = 0; tries < 20; tries++) {
    const uid = process.platform === "linux" ? heldBy(port, from, ["tcp", "tcp6"].map((name) => { try { return readFileSync(`/proc/net/${name}`, "utf8"); } catch { return ""; } }).join("\n"))
      : await listsOwn(port, from) ? process.getuid!() : null;
    if (uid !== null) return uid === process.getuid!();
    await Bun.sleep(50);
  }
  return false;
}
/** To one who is not root lsof tells of that person's own programs alone. */
async function listsOwn(port: number, from: number): Promise<boolean> {
  const child = Bun.spawn(["/usr/sbin/lsof", "-nP", "-a", "-u", String(process.getuid!()), `-iTCP:${port}`, "-Fn"], { stdin: "ignore", stdout: "pipe", stderr: "ignore" });
  return (await new Response(child.stdout).text()).split("\n").some((line) => line.startsWith("n") && line.includes(`:${port}->`) && line.endsWith(`:${from}`));
}

/** Whose the end at `port` is of the connection that came `from` there, by the tables Linux has of them; null while no program has taken it. */
export function heldBy(port: number, from: number, tables: string): number | null {
  const portOf = (address = ""): number => parseInt(address.split(":")[1] ?? "", 16);
  const ends = tables.split("\n").map((line) => line.trim().split(/\s+/)).filter(([, local, remote]) => portOf(local) === port && portOf(remote) === from);
  // one that the listener still holds (SYN_RECV) has its owner, and one that stands and is not taken yet has no inode
  const [end] = ends;
  return ends.length !== 1 || (end![3] !== "03" && end![9] === "0") ? null : Number(end![7]);
}
