import { readFileSync } from "node:fs";

/**
 * A process that was started just now, once it is itself. On Linux it may show the arguments and the environment of this one at first, then nothing, and then its own
 * arguments without an environment: for less than a millisecond mostly, and on a busy PC for up to 400. So it has to have been given one,
 * and where that never shows, this throws: call it where what was started is ended in any case.
 */
export function itself<One extends { readonly pid: number }>(one: One): One {
  if (process.platform !== "linux") return one;
  const told = (pid: number | "self", what: "cmdline" | "environ"): string => readFileSync(`/proc/${pid}/${what}`, "utf8"), ours = told("self", "cmdline");
  for (let looks = 1; ["", ours].includes(told(one.pid, "cmdline")) || told(one.pid, "environ") === ""; looks++) {
    if (looks > 3_000) throw new Error(`Process ${one.pid} has ended, or was given no environment`);
    Bun.sleepSync(1);
  }
  return one;
}

/** What `test` finds beside a process that was given this and nothing else. */
export async function beside<Result>(env: Record<string, string>, test: (pid: number) => Promise<Result>): Promise<Result> {
  const one = Bun.spawn(["sleep", "60"], { env: { ...env, STANDS: "yes" } });
  try {
    return await test(itself(one).pid);
  } finally { one.kill(); await one.exited; }
}

/** The surroundings of this process as they were, once `done` is called; until then `give` sets them, and none of these names is there but those that are given. */
export function surroundings(names: readonly string[]): { give: (env: Record<string, string>) => void; done: () => void } {
  const before = names.map((name) => process.env[name]), give = (env: Record<string, string | undefined>): void => { for (const name of names) if (env[name] === undefined) delete process.env[name]; else process.env[name] = env[name]; };
  return { give, done: () => give(Object.fromEntries(names.map((name, at) => [name, before[at]]))) };
}
