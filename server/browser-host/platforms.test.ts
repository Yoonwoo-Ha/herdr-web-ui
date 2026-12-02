import { describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChromePipe, chromeProgram } from "./chrome.ts";
import { processRows, processTreeMemory, treeMemory } from "./host.ts";

/** where each system keeps Chrome or Edge, as a server finds the one its PC has (chrome.ts chromeProgram) */
describe("the Chrome or Edge a server finds on its PC", () => {
  const found = (platform: string, env: Record<string, string | undefined>, files: string[]) => chromeProgram(platform, env, (file) => files.includes(file));

  it("finds a Mac's Chrome, else its Edge, in /Applications or the user's own ~/Applications", () => {
    const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
    const edge = "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge";
    const own = "/Users/ea/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
    expect(found("darwin", { HOME: "/Users/ea" }, [edge, chrome])).toBe(chrome);
    expect(found("darwin", { HOME: "/Users/ea" }, [edge])).toBe(edge);
    expect(found("darwin", { HOME: "/Users/ea" }, [own])).toBe(own);
    expect(found("darwin", { HOME: "/Users/ea" }, [])).toBeNull();
  });

  it("finds Windows' Chrome per user or for every user, else the Edge every Windows has", () => {
    const env = { LOCALAPPDATA: "C:\\Users\\ea\\AppData\\Local", PROGRAMFILES: "C:\\Program Files", "PROGRAMFILES(X86)": "C:\\Program Files (x86)" };
    const edge = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
    const chrome = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
    const mine = "C:\\Users\\ea\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe";
    expect(found("win32", env, [edge])).toBe(edge);
    expect(found("win32", env, [edge, chrome])).toBe(chrome);
    expect(found("win32", env, [edge, chrome, mine])).toBe(mine);
    expect(found("win32", {}, [edge])).toBeNull();
  });

  it("says the one it found cannot start when it is gone by then, and the server goes on", async () => {
    await expect(ChromePipe.start({ program: "/no/such/chrome", profile: "/no/such/profile", proxyPort: 1 })).rejects.toThrow(/did not start/);
  });

  // in a process of its own: the write to a program already gone fails after the start did, and only that process's
  // exit tells whether anything was left to throw it
  it.skipIf(process.platform === "win32")("lets a program that ends before reading its first command fail its start, and the server goes on", async () => {
    const script = `import { ChromePipe } from ${JSON.stringify(join(import.meta.dir, "chrome.ts"))};
await ChromePipe.start({ program: "/bin/false", profile: "/no/such/profile", proxyPort: 1 }).then(() => process.exit(2), () => {});`;
    const child = Bun.spawn([process.execPath, "-e", script], { stdout: "ignore", stderr: "pipe" });
    const [code, said] = await Promise.all([child.exited, new Response(child.stderr).text()]);
    expect({ code, said }).toEqual({ code: 0, said: "" });
  });

  it("finds Linux's by the PATH the server was started with", () => {
    expect(found("linux", { PATH: "/opt/x:/usr/bin" }, ["/usr/bin/chromium", "/usr/bin/google-chrome-stable"])).toBe("/usr/bin/google-chrome-stable");
    expect(found("freebsd", { PATH: "/usr/bin" }, ["/usr/bin/chromium"])).toBeNull();
  });
});

describe("the memory of a browser's processes", () => {
  it("sums a Linux tree's own memory in kB as /proc tells it, not the program's pages each process maps", async () => {
    const proc = mkdtempSync(join(tmpdir(), "ovis-proc-"));
    try {
      // each process's resident memory counts the program's file pages they all map (80 MB here) in each
      const status = (pid: number, parent: number, own: [anon: number, shmem: number] | null) => {
        mkdirSync(join(proc, String(pid)));
        writeFileSync(join(proc, String(pid), "status"), `Name:\tchrome\nPid:\t${pid}\nPPid:\t${parent}\n${own === null ? "" : `VmRSS:\t${81920 + own[0] + own[1]} kB\nRssAnon:\t${own[0]} kB\nRssFile:\t81920 kB\nRssShmem:\t${own[1]} kB\n`}`);
      };
      status(100, 1, [4000, 96]);
      status(101, 100, [1024, 0]);
      // a kernel thread under it has none
      status(102, 101, null);
      status(200, 1, [999, 0]);
      expect(await processTreeMemory(100, "linux", proc)).toBe(5120 * 1024);
    } finally {
      rmSync(proc, { recursive: true, force: true });
    }
  });

  it("sums the browser and every process below it, from a Mac's ps (KiB) or Windows' list (bytes)", () => {
    const ps = "  100     1  1000\n  101   100   500\n  102   101   250\n  200     1  9999\n";
    expect(treeMemory(100, processRows(ps, 1024))).toBe(1750 * 1024);
    expect(treeMemory(101, processRows("100 1 10\r\n101 100 20\r\n102 101 30\r\n", 1))).toBe(50);
    expect(treeMemory(300, processRows(ps, 1024))).toBeNull();
  });
});
