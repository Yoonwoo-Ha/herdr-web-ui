import { expect, it } from "bun:test";
import { chmodSync, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withTempDir } from "../../../../packages/protocol/fs-test-helpers.ts";
import { virtualScreen } from "./virtual-screen.ts";

const linux = it.skipIf(process.platform !== "linux");
/** A program in place of Xvfb, which writes down what it was started with. */
const inPlace = (dir: string, does: string): string => {
  const program = join(dir, "Xvfb");
  writeFileSync(program, `#!/bin/sh\necho "$$ $@" >> "${dir}/started"\n${does}\n`);
  chmodSync(program, 0o755);
  return program;
};
const started = (dir: string): string[] => readFileSync(join(dir, "started"), "utf8").trim().split("\n");
const runs = (pid: string): boolean => existsSync(`/proc/${pid}`) && !/^State:\s+Z/m.test(readFileSync(`/proc/${pid}/status`, "utf8"));
const until = async (so: () => boolean): Promise<void> => {
  const deadline = Date.now() + 5_000;
  while (!so() && Date.now() < deadline) await Bun.sleep(10);
};

linux("shows nobody without its cookie, which is this user's alone, and is on no network", () => withTempDir("ovis-screen-", async (dir) => {
  const screen = (await virtualScreen(dir, () => inPlace(dir, "echo 1 >&3; exec sleep 30")))!;
  const [, ...args] = started(dir)[0]!.split(" ");
  expect(args.join(" ")).toBe(`${screen.env.DISPLAY} -displayfd 3 -screen 0 2560x1600x24 -nolisten tcp -auth ${screen.env.XAUTHORITY} -terminate`);
  expect([statSync(screen.env.XAUTHORITY).mode & 0o777, readFileSync(screen.env.XAUTHORITY).includes("MIT-MAGIC-COOKIE-1")]).toEqual([0o600, true]);
  const pid = started(dir)[0]!.split(" ")[0]!;
  expect(runs(pid)).toBe(true);
  screen.close();
  await until(() => !runs(pid));
  expect(runs(pid)).toBe(false);
}));

linux("ends the one that was left on that profile without a browser, as another one starts there", () => withTempDir("ovis-screen-", async (dir) => {
  const find = (): string => inPlace(dir, "echo 1 >&3; read never < /dev/zero");
  await virtualScreen(dir, find);
  const next = (await virtualScreen(dir, find))!, [left, its] = started(dir).map((line) => line.split(" ")[0]!);
  await until(() => !runs(left!));
  expect([runs(left!), runs(its!)]).toEqual([false, true]);
  next.close();
}));

linux("tries other numbers where one is taken, and gives none where it never starts, or there is no Xvfb", () => withTempDir("ovis-screen-", async (dir) => {
  expect(await virtualScreen(dir, () => inPlace(dir, "exit 1"))).toBeNull();
  const numbers = started(dir).map((line) => line.split(" ")[1]);
  expect([numbers.length, new Set(numbers).size > 1]).toEqual([5, true]);
  expect(await virtualScreen(dir, () => null)).toBeNull();
}));
