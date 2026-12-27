import { cpSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { assetsRoot } from "../apps/host/platform/entries.ts";
import { refuseHeavyHere } from "./no-heavy-here.ts";

const repo = resolve(import.meta.dir, "..");

const isFile = (path: string): boolean => { try { return statSync(path).isFile(); } catch { return false; } };

/**
 * A client a server can serve, as a build always leaves it: a shell that loads an entry bundle, every bundle it names,
 * and the service worker and manifest the app registers and links.
 */
export function completeClient(dist: string): boolean {
  let shell: string;
  try { shell = readFileSync(join(dist, "index.html"), "utf8"); } catch { return false; }
  const named = [...shell.matchAll(/(?:src|href)="\.?\/(assets\/[^"?#]+)/g)].map((match) => match[1]!);
  return /<script\b[^>]*\btype="module"[^>]*\bsrc="\.?\/assets\//.test(shell)
    && [...named, "sw.js", "manifest.webmanifest"].every((file) => isFile(join(dist, file)));
}

/** Whether it holds the new screens in its next/, with every bundle their page names. */
export function hasNewScreens(dist: string): boolean {
  let page: string;
  try { page = readFileSync(join(dist, "next", "index.html"), "utf8"); } catch { return false; }
  const named = [...page.matchAll(/(?:src|href)="\/(next\/assets\/[^"?#]+)/g)].map((match) => match[1]!);
  return named.length > 0 && named.every((file) => isFile(join(dist, file)));
}

async function tee(stream: ReadableStream<Uint8Array>, to: NodeJS.WriteStream): Promise<string> {
  let text = "";
  const decoder = new TextDecoder();
  for await (const chunk of stream) {
    to.write(chunk);
    text += decoder.decode(chunk, { stream: true });
  }
  return text + decoder.decode();
}

const owned = new Set<string>();
const removeOwned = (): void => {
  for (const folder of owned) rmSync(folder, { recursive: true, force: true });
  owned.clear();
};
/** The builds this process started and has not seen end, each Vite's own process, stopped by its pid alone. */
const builds = new Set<Bun.Subprocess>();
const disown = (folder: string): void => {
  owned.delete(folder);
  rmSync(folder, { recursive: true, force: true });
};

const endRun = (): void => {
  for (const build of builds) build.kill("SIGKILL");
  removeOwned();
};

/**
 * A folder this process made goes when the process ends, once no build of its own still writes there. At its exit the
 * builds are killed and the folders removed. On SIGINT or SIGTERM with no other handler there as the signal came, a
 * build still running is killed outright (its output is a throwaway folder, and SIGKILL cannot be ignored, so waiting
 * for it ends), the folders go, and the signal ends the run as it would have (128 + its number). A script that handles
 * the signal is left alone: its shutdown runs with its build and folders as they are, and its exit ends them. The
 * handler goes first in the list, so it counts the others before any has run.
 */
function own(folder: string): void {
  if (!process.listeners("exit").includes(endRun)) {
    process.on("exit", endRun);
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
      process.prependOnceListener(signal, () => {
        // a script that handles the signal ends itself, its build and folders untouched until its exit
        if (process.listenerCount(signal) > 0) return;
        void Promise.all([...builds].map(async (build) => { build.kill("SIGKILL"); await build.exited; })).then(() => {
          removeOwned();
          process.kill(process.pid, signal);
        });
      });
    }
  }
  owned.add(folder);
}

/**
 * An OVIS_ASSETS root whose dist/ is exactly `dist`, for a host started as a process of its own, which serves
 * <OVIS_ASSETS>/dist: the folder that holds it when it is called dist, else a folder of this run's linking dist to it.
 */
export function assetsFor(dist: string, tmp: string = tmpdir()): string {
  if (basename(dist) === "dist") return dirname(resolve(dist));
  const root = mkdtempSync(join(tmp, "ovis-client-root-"));
  own(root);
  symlinkSync(resolve(dist), join(root, "dist"), "junction");
  return root;
}

async function buildForRun(what: string, root: string, env: Record<string, string | undefined>, tmp: string): Promise<string> {
  const folder = mkdtempSync(join(tmp, "ovis-client-"));
  own(folder);
  const dist = join(folder, "dist");
  // any way the build fails, from a process that will not start to an output that will not read, removes the folder
  try {
    console.log(`${what}: building the web client for this run into ${dist}; the checkout's dist/ is left as it is`);
    // Vite itself, as build-cache.ts runs it for a build with arguments (no cache), from its own entry file so that the
    // process this one stops is Vite's (`bun --bun vite` starts it in a process of its own, which SIGKILL never reaches).
    // Vite locks a build per command, root, config and mode, not per output: a run building its own folder passes the
    // lock another run's build in this checkout holds (https://vite.dev/guide/cli#process-locks)
    const vite = [join(root, "node_modules", "vite", "bin", "vite.js"), join(root, "node_modules", ".bin", "vite")].find(isFile);
    if (vite === undefined) throw new Error(`${what}: no Vite installed in ${root}: run bun install`);
    const child = Bun.spawn([process.execPath, vite, "build", "apps/web", "--outDir", dist, "--emptyOutDir", "--bypass-lock"], { cwd: root, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    builds.add(child);
    void child.exited.then(() => builds.delete(child));
    const [out, err, code] = await Promise.all([tee(child.stdout, process.stdout), tee(child.stderr, process.stderr), child.exited]);
    if (code !== 0) throw new Error(`${what}: the web client did not build (exit ${code}):\n${out}${err}`);
    if (!completeClient(dist)) throw new Error(`${what}: the web client's build exited 0 but left no complete client in ${dist}`);
    return dist;
  } catch (error) {
    disown(folder);
    throw error;
  }
}

const runs = new Map<string, Promise<string>>();
const built = new Map<string, string>();

export interface EnsureClientOptions {
  readonly root?: string;
  readonly env?: Record<string, string | undefined>;
  readonly tmp?: string;
}

/**
 * The web client this run's servers serve, ready before the script starts a test session, a server or a browser, after
 * refusing on a PC marked no-heavy-here. A client named to the run is served as it is when it is complete, and refused,
 * never written, when it is not: OVIS_TEST_CLIENT_DIR, the dist/ a run built for its browser scripts (check.ts, `bun run
 * test:ui`, ci-browser-parallel.ts for its workers), read by this alone, then OVIS_ASSETS, where the server is told its
 * install is. Otherwise no dist/ is taken on trust, whatever it holds: the client is built once per process into a
 * folder of the run's, removed when the process ends, and the checkout's dist/ is never written. Throws the build's own
 * output when it fails.
 */
export function ensureBuiltClient(what: string, options: EnsureClientOptions = {}): Promise<string> {
  // the refusal every Ovis test script gives (scripts/test-herdr.ts), whichever of the two a script meets first
  refuseHeavyHere("this Ovis test script");
  const root = resolve(options.root ?? repo);
  const env = options.env ?? process.env;
  const given = env["OVIS_TEST_CLIENT_DIR"] ? ["OVIS_TEST_CLIENT_DIR", resolve(env["OVIS_TEST_CLIENT_DIR"])] as const
    : env["OVIS_ASSETS"] ? ["OVIS_ASSETS", resolve(assetsRoot(env, root), "dist")] as const : null;
  if (given !== null) {
    const [variable, named] = given;
    if (!completeClient(named)) return Promise.reject(new Error(`${what}: ${variable} names ${named}, which holds no complete web client; this run never writes a folder it is named. Build that one, or unset ${variable}.`));
    built.set(root, named);
    return Promise.resolve(named);
  }
  let run = runs.get(root);
  if (!run) {
    run = buildForRun(what, root, env, options.tmp ?? tmpdir());
    runs.set(root, run);
    run.then((dir) => built.set(root, dir), () => {});
  }
  return run;
}

const whole = new Map<string, Promise<string>>();

/**
 * ensureBuiltClient's client with the new screens (next/client) in its next/, as `bun run build` leaves both. One that
 * lacks them is not written: a copy of this run's own gets the new screens built into it.
 */
export function ensureNewClient(what: string): Promise<string> {
  let run = whole.get(what);
  if (!run) whole.set(what, run = withNewScreens(what));
  return run;
}

async function withNewScreens(what: string): Promise<string> {
  const earlier = await ensureBuiltClient(what);
  if (hasNewScreens(earlier)) return earlier;
  const folder = mkdtempSync(join(tmpdir(), "ovis-both-clients-")), dist = join(folder, "dist");
  own(folder);
  cpSync(earlier, dist, { recursive: true });
  const child = Bun.spawn([process.execPath, "--bun", join(repo, "node_modules", "vite", "bin", "vite.js"), "build", "next/client", "--config", "next/bridge/vite.config.ts", "--outDir", join(dist, "next"), "--emptyOutDir", "--bypass-lock"], { cwd: repo, stdin: "ignore", stdout: "inherit", stderr: "inherit" });
  builds.add(child);
  const code = await child.exited;
  builds.delete(child);
  if (code !== 0) throw new Error(`${what}: the new screens did not build (exit ${code})`);
  built.set(repo, dist);
  return dist;
}

/** The client ensureBuiltClient made ready for this run, for each server's distDir; an error before it has. */
export function runClientDir(root: string = repo): string {
  const dir = built.get(resolve(root));
  if (dir === undefined) throw new Error("the web client for this run is not ready: await ensureBuiltClient before starting a server that serves it");
  return dir;
}
