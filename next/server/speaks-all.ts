import { homedir } from "node:os";
import { locate, shellHas } from "../agents/homes.ts";
import type { CollieAgent } from "../protocol/v1.ts";
import { type Speaks, USUAL_PLACES, whyNot } from "./speaks.ts";
import { CLAUDE_SPEAKS } from "./speaks-claude.ts";
import { CODEX_SPEAKS, Told } from "./speaks-codex.ts";

/** Every agent that a Collie can be, the one that is taken without a choice first. */
const ALL: readonly Speaks[] = [CLAUDE_SPEAKS, CODEX_SPEAKS];
export const speaksOf = (id: string | undefined): Speaks | undefined => ALL.find((one) => one.id === id);

/** Which of them can be taken on this PC now, and why not the others. Each program is asked itself, with all of the person's surroundings. */
export const agentsHere = (): Promise<CollieAgent[]> => Promise.all(ALL.map(async ({ id, name, places, signedIn, isTold }): Promise<CollieAgent> => {
  const one = { id, name }, found = await locate(id, undefined, [...places.map((place) => place.replace("$HOME", homedir())), ...USUAL_PLACES]);
  if (!found) return { ...one, why: "not_installed" };
  const asked = Bun.spawn(["/bin/sh", "-c", signedIn], { cwd: homedir(), env: found.env, stdin: "ignore", stdout: isTold ? "pipe" : "ignore", stderr: "ignore", timeout: ASKED_MS });
  const said = isTold ? await new Response(asked.stdout).text() : "", why = whyNot(await asked.exited);
  if (why !== "lacks") return why ? { ...one, why } : one;
  // it is started in a terminal, whose shell may have what a service has not
  const { needs = "" } = Told.parse(JSON.parse(said));
  return await shellHas(needs) ? one : { ...one, why, needs };
}));
const ASKED_MS = 10_000;
