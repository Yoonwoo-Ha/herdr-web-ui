import { readFileSync } from "node:fs";

/** What `test` finds beside a process that was given this and nothing else. */
export async function beside<Result>(env: Record<string, string>, test: (pid: number) => Promise<Result>): Promise<Result> {
  const one = Bun.spawn(["sleep", "60"], { env: { ...env, STANDS: "yes" } });
  try {
    // for a moment it still shows what this process was given, and then nothing
    while (!readFileSync(`/proc/${one.pid}/environ`, "utf8").split("\0").includes("STANDS=yes")) await Bun.sleep(1);
    return await test(one.pid);
  } finally { one.kill(); await one.exited; }
}

/** The surroundings of this process as they were, once `done` is called; until then `give` sets them, and none of these names is there but those that are given. */
export function surroundings(names: readonly string[]): { give: (env: Record<string, string>) => void; done: () => void } {
  const before = names.map((name) => process.env[name]), give = (env: Record<string, string | undefined>): void => { for (const name of names) if (env[name] === undefined) delete process.env[name]; else process.env[name] = env[name]; };
  return { give, done: () => give(Object.fromEntries(names.map((name, at) => [name, before[at]]))) };
}
