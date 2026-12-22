import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { bunFloor } from "../packages/protocol/bun-requirement.ts";
import { HC_UPDATE_FIRST, HC_UPDATE_REQUIRED, MIN_HC_VERSION } from "../packages/protocol/hc-version.ts";
import { bunAsset, BUNS, bunSum, download, exitCode, FIRST_FLOOR, NoAnswer, npmUnreachable, refusalsDue, run, TimedOut, unanswered, verdictOf } from "./source-upgrade-probe.ts";
import { parseWorkflow, root } from "./shell-workflow-rules.ts";
import { outsidePaths } from "./workflow-paths.test-helpers.ts";

const sentence = "Ovis 0.5.19 needs Bun 1.5 or newer; this PC has 1.4.2. Run `bun upgrade` on the PC, then press Update and restart.";
const ran = "/home/u/.bun/bin/bun --bun run failed: $ bun scripts/typecheck.ts\n";
const candidate = (floor: string | null, version = "0.5.19") => JSON.stringify({ version, ...(floor === null ? {} : { engines: { bun: `>=${floor}` } }) });

describe("what an update must come to", () => {
  it("is to be installed on every Bun from the candidate's floor on", () => {
    for (const [floor, bun] of [["1.4.0", "1.4.0"], ["1.4.0", "1.5.0"], ["1.5.0", "1.5.0"], [null, "1.4.0"]] as const) expect(refusalsDue(candidate(floor), "0.5.19", bun)).toBeNull();
  });

  it("is the one sentence with that version and that Bun on an older one", () => {
    expect(refusalsDue(candidate("1.5.0"), "0.5.19", "1.4.2")).toEqual([sentence]);
    // between two releases package.json names the version before the one on offer
    expect(refusalsDue(candidate("1.5.0", "0.5.18"), "0.5.19", "1.4.2")).toEqual([sentence, sentence.replace("0.5.19", "0.5.18")]);
  });

  it("is herdr-core's sentence where that alone is too old", () => {
    expect(refusalsDue(candidate("1.4.0"), "0.5.19", "1.4.2", "0.1.17")).toEqual([HC_UPDATE_FIRST]);
    expect(refusalsDue(candidate("1.4.0"), "0.5.19", "1.4.2", MIN_HC_VERSION)).toBeNull();
    expect(refusalsDue(candidate("1.5.0"), "0.5.19", "1.4.2", "0.1.17")).toEqual([sentence]);
  });
});

describe("what an install that did not go through comes to", () => {
  it("is TOLD where the app shows the sentence that is due, alone or behind the command an older updater ran", () => {
    for (const due of [sentence, HC_UPDATE_FIRST]) for (const before of ["", ran]) expect(verdictOf(before + due, [due])).toBe("TOLD");
  });

  it("is FAILED where the update had to go through, whatever the text", () => {
    for (const said of [sentence, ran + sentence, ran + HC_UPDATE_FIRST, "The update's dependencies could not be installed."]) expect(verdictOf(said, null)).toBe("FAILED");
  });

  it("is FAILED for another version, Bun or reason than the one that is due", () => {
    for (const said of [sentence.replace("0.5.19", "0.5.18"), sentence.replace("1.5 or", "1.6 or"), sentence.replace("1.4.2", "1.4.0"), HC_UPDATE_FIRST]) expect(verdictOf(said, [sentence])).toBe("FAILED");
  });

  it("is FAILED for a wall of text, also with the sentence somewhere in it", () => {
    expect(verdictOf(`${ran}Usage: bun run check fast | integration`, [sentence])).toBe("FAILED");
    expect(verdictOf(`error: script "build" exited\n${sentence}`, [sentence])).toBe("FAILED");
    // the server before was stopped for a start that had to fail
    expect(verdictOf(`${HC_UPDATE_REQUIRED} Previous version restored.`, [HC_UPDATE_FIRST])).toBe("FAILED");
    expect(verdictOf(`${sentence}\nerror: script "typecheck" exited with code 1`, [sentence])).toBe("FAILED");
  });
});

describe("the probe's exit code", () => {
  it("is 0 only where every Bun came to what it must, and names a failure of the update before anything else", () => {
    expect(exitCode(["INSTALLED"])).toBe(0);
    expect(exitCode(["TOLD", "INSTALLED"])).toBe(0);
    expect(exitCode(["INSTALLED", "NO ANSWER"])).toBe(3);
    expect(exitCode(["NO ANSWER", "NOT RUN"])).toBe(2);
    expect(exitCode(["NO ANSWER", "NOT RUN", "FAILED"])).toBe(1);
  });
});

describe("the Bun the probe downloads", () => {
  it("is the release's file for this system", () => {
    expect(bunAsset("linux", "x64")).toBe("bun-linux-x64");
    expect(bunAsset("darwin", "arm64")).toBe("bun-darwin-aarch64");
    expect(() => bunAsset("win32", "x64")).toThrow("Linux and macOS");
  });

  it("has a sum of its own here for every system, this version's floor and the first one included", () => {
    const floor = bunFloor(readFileSync(join(import.meta.dir, "..", "package.json"), "utf8"))!;
    for (const version of new Set([FIRST_FLOOR, floor, ...Object.keys(BUNS)])) for (const platform of ["linux", "darwin"] as const) for (const arch of ["x64", "arm64"]) {
      expect(bunSum(version, bunAsset(platform, arch))).toMatch(/^[0-9a-f]{64}$/);
    }
    const sums = Object.values(BUNS).flatMap((assets) => Object.values(assets));
    expect(new Set(sums).size).toBe(sums.length);
    expect(() => bunSum("1.3.0", "bun-linux-x64")).toThrow("Bun 1.3.0 has no sums in BUNS");
  });
});

describe("GitHub or npm not answering", () => {
  it("is told from a file that is not there", async () => {
    let asked = 0;
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: async (request) => {
      asked++;
      const path = new URL(request.url).pathname;
      if (path === "/silent") await new Promise(() => {});
      return path === "/there" ? new Response("zip") : new Response("no", { status: path === "/gone" ? 404 : 503 });
    } });
    try {
      const at = (path: string) => download(`${server.url.origin}${path}`, 0.2, 1);
      expect(new TextDecoder().decode(await at("/there"))).toBe("zip");
      asked = 0;
      const gone = await at("/gone").catch((error: unknown) => error);
      expect(gone).toBeInstanceOf(Error);
      expect(gone).not.toBeInstanceOf(NoAnswer);
      expect(asked).toBe(1);
      for (const path of ["/busy", "/silent"]) {
        asked = 0;
        expect(await at(path).catch((error: unknown) => error)).toBeInstanceOf(NoAnswer);
        expect(asked).toBe(3);
      }
    } finally { await server.stop(true); }
    expect(await download(server.url.href, 0.2, 1).catch((error: unknown) => error)).toBeInstanceOf(NoAnswer);
  });

  it("is read from what bun install says", () => {
    // Bun 1.4.0's and 1.5.0's own words for a registry that refuses, has no address, cuts the line or is out of order
    for (const said of ["error: ConnectionRefused downloading tarball left-pad@1.3.0", "error: DNSResolveFailed downloading tarball left-pad@1.3.0", "error: ConnectionClosed downloading tarball left-pad@1.3.0",
      "error: GET https://registry.npmjs.org/left-pad/-/left-pad-1.3.0.tgz - 503"]) {
      expect(unanswered(said)).toBe(true);
      expect(unanswered(`bun install v1.4.0 (abc)\n${said}\n`)).toBe(true);
      expect(unanswered(`/home/u/.bun/bin/bun install --frozen-lockfile failed: ${said}`)).toBe(true);
    }
    for (const said of ["error: GET https://registry.npmjs.org/left-pad/-/left-pad-1.3.0.tgz - 404", "error: lockfile had changes, but lockfile is frozen", "error: Integrity check failed for tarball: left-pad",
      "error: postinstall script from \"x\" exited with 1", "error: InvalidURL downloading tarball left-pad@1.3.0", "Usage: bun install [flags]"]) {
      expect(unanswered(said)).toBe(false);
      // nor is a failure of its own among others
      expect(unanswered(`error: ConnectionRefused downloading tarball ms@2.0.0\n${said}\nerror: ConnectionRefused downloading tarball which@2.0.2`)).toBe(said.startsWith("Usage"));
    }
  });

  it("is read from the server's log for the update's own install alone, and with no step seen", () => {
    const refused = "error: ConnectionRefused downloading tarball which@2.0.2";
    const install = "Update failed: /home/u/.bun/bin/bun install --frozen-lockfile failed: ";
    for (const log of [`${install}${refused}\n`, `Ovis listening on http://127.0.0.1:7317\n${install}${refused}\n${install}${refused}\n`,
      // an updater keeps the last 8000 characters of what the install said
      `${install}@9.0.0\n${refused}\n{"event":"herdr.rpc.failed"}\n`]) expect(npmUnreachable(log)).toBe(true);
    for (const log of ["", `${refused}\n`, `${install}error: lockfile had changes, but lockfile is frozen\n`,
      // another step that fetches something, and a failure before one: the update's own to answer for
      `Update failed: /home/u/.bun/bin/bun run build failed: ${refused}\n`, `Update failed: /home/u/.bun/bin/bun --bun run failed: $ bun scripts/typecheck.ts\n${refused}\n`,
      `Update failed: git fetch --quiet failed: 128\n${install}${refused}\n`]) expect(npmUnreachable(log)).toBe(false);
  });
});

describe("a command the probe runs", () => {
  it("is killed with all it started when it is not done in time", async () => {
    const since = performance.now();
    // the child of the shell holds its output open: killing the shell alone would leave the probe waiting for it
    const late = await run(["sh", "-c", "echo started; sleep 30 & wait"], { seconds: 0.3 }).catch((error: unknown) => error);
    expect(late).toBeInstanceOf(TimedOut);
    expect((late as Error).message).toEndWith("was not done within 0.3 s: started");
    expect(performance.now() - since).toBeLessThan(15_000);
  });

  it("gives its output, or the last words of both its streams with the code it ended with", async () => {
    expect(await run(["sh", "-c", "echo a; echo b >&2"])).toBe("a");
    await expect(run(["sh", "-c", "echo why >&2; exit 4"])).rejects.toThrow("exited with 4: why");
    // a failure of its own on one stream is not hidden by npm's on the other
    const both = await run(["sh", "-c", "echo 'error: postinstall script exited with 1'; echo 'error: ConnectionRefused downloading tarball ms@2.0.0' >&2; exit 1"]).catch((error: unknown) => error);
    expect((both as Error).message).toEndWith("exited with 1: error: ConnectionRefused downloading tarball ms@2.0.0\nerror: postinstall script exited with 1");
    expect(unanswered((both as Error).message)).toBe(false);
    await expect(run(["/nowhere/at-all"])).rejects.toThrow("ENOENT");
  });
});

// The paths end one import away from what runs, with the files that decide which runtime the new version comes up on: a
// walk over every import reaches most of the server, so nearly every pull request would run the probes. ci.yml tests that
// rest on each of them, and release-validate.yml runs both probes before a release, whatever changed.
describe("the pull requests that run the probes", () => {
  const workflow = parseWorkflow(join(root, ".github/workflows/upgrade-probe.yml"));
  // imported, and yet nothing an update does depends on them
  const LEFT_OUT: Record<string, string> = {
    "packages/protocol/protocol.ts": "the default port alone: the probes name one",
    "scripts/no-heavy-here.ts": "keeps the probe off a maintainer's own PC",
    "scripts/pc-row-convention.ts": "a check of the source that an update leaves out",
    "scripts/pty-sidecar.ts": "which file the PTY host is: an install goes on without one",
    "scripts/test-hc.ts": "stops the probe's own cores, with --hc",
  };

  it("are the ones that change a file which a probe, what the old updater runs of the new version, or its start imports", () => {
    const runs = ["scripts/source-upgrade-probe.ts", "scripts/upgrade-probe.ts", "scripts/server-install.ts", "scripts/typecheck.ts", "scripts/bun-floor.ts",
      "apps/host/managed.ts", "apps/host/launch-plan.ts", "apps/host/supervisor.ts"];
    expect(outsidePaths(workflow, runs)).toEqual(Object.keys(LEFT_OUT));
  });

  it("are also the ones that change what decides the runtime, down to the dial that asks whether herdr listens", () => {
    const decide = ["apps/host/herdr-core/runtime-choice.ts", "apps/host/herdr-core/runtime-start.ts", "apps/host/herdr/runtime-select.ts"];
    expect(outsidePaths(workflow, decide).filter((file) => /^apps\/host\/herdr(?:\/|-core\/runtime-)/.test(file))).toEqual([]);
  });

  it("are not the ones that change a test of those alone", () => {
    const tests = ["apps/host/herdr/wire.test.ts", "apps/host/herdr/pending-input.test-helpers.ts", "apps/host/herdr-core/runtime-choice.test.ts"];
    expect(outsidePaths(workflow, tests)).toEqual(expect.arrayContaining(tests));
  });
});
