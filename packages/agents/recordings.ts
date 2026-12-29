import { readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Agent } from "./agent.ts";
import { AGENTS } from "./index.ts";

/**
 * Real screens and records of an agent's program lie in `<id>/recordings/`, each with what the folder makes of it beside
 * it; `.screens` are several looks at an answer that is being written, parted by a form feed. What was read wrong is recorded there. `bun packages/agents/recordings.ts` writes the results anew; read what git shows.
 */
export interface Recording { file: string; result: string; agent: Agent }

export const recordings = (): Recording[] => AGENTS.flatMap((agent) =>
  [...new Bun.Glob(`${agent.id}/recordings/*.{txt,ansi,jsonl,screens}`).scanSync({ cwd: import.meta.dir })].sort().map((name) => {
    const file = join(import.meta.dir, name);
    return { file, agent, result: join(dirname(file), `${basename(file).replace(/\.\w+$/, "")}.json`) };
  }));

export async function resultOf({ file, agent }: Recording): Promise<unknown> {
  if (file.endsWith(".jsonl")) return { ...await agent.records?.read(file, { files: true }), ...(await agent.records?.work?.(file))?.goesOn() };
  const screen = readFileSync(file, "utf8");
  if (file.endsWith(".screens")) return screen.split("\n\f\n").map(agent.writes!());
  return { question: agent.question?.(screen) ?? null, input: agent.input?.(screen) ?? null, suggestion: agent.suggestion?.(screen) ?? null, ...agent.background?.shown?.(screen) ? { background: true } : {}, ...agent.staysPut?.(screen) ? { staysPut: agent.staysPut(screen) } : {}, ...agent.readsNow?.(screen, ["Bash"]) ? { readsNow: agent.readsNow(screen, ["Bash"]) } : {}, ...(agent.unsaid?.(Bun.stripANSI(screen)) ?? null) !== null ? { unsaid: true } : {} };
}

if (import.meta.main) for (const recording of recordings()) writeFileSync(recording.result, `${JSON.stringify(await resultOf(recording), null, 1)}\n`);
