import { expect, it } from "bun:test";
import { jobProcessesBelow, linuxForegroundJob } from "./foreground-job.ts";

function fixture(parent = 10) {
  const stat = (name: string, parentId: number, group: number, born: number) =>
    `0 (${name}) S ${parentId} ${group} 10 34817 12 ${"0 ".repeat(13)}${born} 0`;
  const files = new Map([
    ["/proc/10/stat", stat("bash", 1, 10, 10)],
    ["/proc/12/stat", stat("codex", parent, 12, 20)],
    ["/proc/12/cmdline", "codex\0--remote\0unix:///tmp/example/codex.sock\0"],
  ]);
  const read = (file: string) => {
    const value = files.get(file);
    if (value === undefined) throw new Error(file);
    return value;
  };
  return { files, read };
}

it.each([10, 11])("reads the foreground leader from the shell's terminal even through a launcher (parent %i)", parent => {
  const { read } = fixture(parent);
  expect(linuxForegroundJob(10, read)).toEqual({
    pid: 12, name: "codex", argv: ["codex", "--remote", "unix:///tmp/example/codex.sock"], identity: "10:10/12:20",
  });
});

it.each(["other tty", "other session", "background", "pid reused", "shell changed", "unreadable", "zombie"])("ignores an uncertain foreground job: %s", reason => {
  const { read, files } = fixture();
  const file = "/proc/12/stat";
  const job = files.get(file)!;
  if (reason === "other tty") files.set(file, job.replace("34817", "34818"));
  if (reason === "other session") files.set(file, job.replace("10 34817", "11 34817"));
  if (reason === "background") files.set(file, job.replace("34817 12", "34817 13"));
  if (reason === "unreadable") files.delete("/proc/12/cmdline");
  if (reason === "zombie") files.set(file, job.replace(") S ", ") Z "));
  expect(linuxForegroundJob(10, path => {
    if (path.endsWith("/cmdline")) {
      if (reason === "pid reused") files.set(file, job.replace("20 0", "22 0"));
      if (reason === "shell changed") files.set("/proc/10/stat", read("/proc/10/stat").replace("34817 12", "34817 13"));
    }
    return read(path);
  })).toBeNull();
});

it("keeps the empty arguments of the foreground leader", () => {
  const { files, read } = fixture();
  files.set("/proc/12/cmdline", "codex\0\0--remote\0\0");
  expect(linuxForegroundJob(10, read)?.argv).toEqual(["codex", "", "--remote", ""]);
});

it.skipIf(process.platform !== "linux")("keeps the empty arguments of a process below the leader", async () => {
  const shell = Bun.spawn(["/bin/bash", "-c", `/bin/sh -c 'echo; read -r _' '' x '' <&0 & wait`], { stdin: "pipe", stdout: "pipe" });
  try {
    await shell.stdout.getReader().read();
    expect((await jobProcessesBelow(shell.pid))?.map((entry) => entry.argv)).toEqual([["/bin/sh", "-c", "echo; read -r _", "", "x", ""]]);
  } finally {
    await shell.stdin.end();
    await shell.exited;
  }
});
