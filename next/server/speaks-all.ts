import { homedir } from "node:os";
import { locate } from "../agents/homes.ts";
import type { CollieAgent } from "../protocol/v1.ts";
import { type Speaks, USUAL_PLACES } from "./speaks.ts";
import { CLAUDE_SPEAKS } from "./speaks-claude.ts";
import { CODEX_SPEAKS } from "./speaks-codex.ts";

/** Every agent that a Collie can be, the one that is taken without a choice first. */
const ALL: readonly Speaks[] = [CLAUDE_SPEAKS, CODEX_SPEAKS];
export const speaksOf = (id: string | undefined): Speaks | undefined => ALL.find((one) => one.id === id);

/** Which of them can be taken on this PC now, and why not the others. Each program is asked itself whether somebody is signed in. */
export const agentsHere = (): Promise<CollieAgent[]> => Promise.all(ALL.map(async ({ id, name, places, signedIn }): Promise<CollieAgent> => {
  const one = { id, name }, [program = "", ...rest] = signedIn.split(" "), found = await locate(program, undefined, [...places.map((place) => place.replace("$HOME", homedir())), ...USUAL_PLACES]);
  if (!found) return { ...one, why: "not_installed" };
  // with all of the person's surroundings, as they may be signed in by a key there
  const asked = Bun.spawn([found.path, ...rest], { env: found.env, stdin: "ignore", stdout: "ignore", stderr: "ignore", timeout: ASKED_MS });
  return await asked.exited === 0 ? one : { ...one, why: "signed_out" };
}));
const ASKED_MS = 10_000;
