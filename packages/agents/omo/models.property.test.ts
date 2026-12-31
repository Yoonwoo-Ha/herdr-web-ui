import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fc } from "../../protocol/property.test-helpers.ts";
import { leftOf } from "../../wire/context.ts";
import { agentOf } from "../index.ts";

/** What OmO says under its box: how full the conversation is, of a window that it may only suppose, whether it or its model's own program will shorten it, and all that stands around that. */
interface Foot { folder: string; branch: string | null; middle: string[]; percent: number | null; window: number; supposed: boolean; auto: boolean; lent: boolean; model: string; level: string }
const trimmed = (number: number): string => number.toFixed(1).replace(/\.0$/, ""), short = (tokens: number): string => tokens < 1_000 ? `${tokens}` : tokens < 10_000 ? `${trimmed(tokens / 1_000)}K` : tokens < 1_000_000 ? `${Math.round(tokens / 1_000)}K` : `${trimmed(tokens / 1_000_000)}M`;
const sizeOf = ({ percent, window, supposed }: Foot): string => `/${supposed ? "~" : ""}${short(window)} (${percent === null ? "?" : `${percent.toFixed(1)}%`})`;
/** `text` from its end, in so many columns. */
const ending = (text: string, columns: number): string => text.length <= columns ? text : columns < 1 ? "" : `…${text.slice(text.length - columns + 1)}`;
/** The line in so many columns, as `planFooterLayout` in OmO's `footer-layout.ts` fits it: first the name of the model gets shorter, then what is in the middle goes from its end, then the folder is cut, and at last all of the left side. */
function footer(foot: Foot, columns: number): string {
  const { folder, branch, middle, percent, window, auto, lent, model, level } = foot, tail = `${percent === null ? "?" : short(Math.round(percent * window / 100))}${sizeOf(foot)}${auto ? " (auto)" : ""}${lent ? " (SDK)" : ""}`, forms = [`(stub) ${model} • effort ${level} (shift+tab)`, `(stub) ${model}:${level}`, `${model}:${level}`];
  const line = (left: string, right: string): string => left + right.padStart(columns - left.length), joined = (folder: string, parts: readonly string[]): string => [folder, ...branch === null ? [] : [branch], ...parts, tail].join(" • ");
  for (const right of forms) for (const parts of [middle, ...middle.map((_, at) => [...middle.slice(0, middle.length - at - 1), "…"]), []]) {
    const room = columns - 2 - right.length - joined("", parts).length;
    if (folder.length <= room || (room >= 2 && (folder.length > columns / 3 || parts.length === 0))) return line(joined(ending(folder, room), parts), right);
  }
  const last = forms.at(-1)!, room = columns - 2 - last.length, cut = ending(joined(folder, []), room);
  // that word stands there whole or not at all
  if (lent && !cut.includes("(SDK)")) return footer({ ...foot, lent: false }, columns);
  return room >= 1 ? line(cut, last) : last.slice(0, columns);
}
const DRAWN: Foot = { folder: "~/shop", branch: null, middle: ["$0.000+?"], percent: 1.2, window: 128_000, supposed: false, auto: true, lent: false, model: "stub-large", level: "medium" };
const foot: fc.Arbitrary<Foot> = fc.record({
  // a folder and a conversation may be called as if they said it
  folder: fc.constantFrom("~/shop", "~/work/10%-5/200K", "/home/someone/.cache/work/g-omo-model-1798046835302", "~/work/200K (50.0%)", "~/work/1K/200K (50.0%) (auto)  old"), branch: fc.constantFrom(null, "master", "feature/50%-off"), middle: fc.subarray(["Shop work (20.0%)", "100K/200K (50.0%) (auto)", "CH85.1%", "$0.000+?"]),
  percent: fc.option(fc.oneof(fc.double({ min: 0, max: 130, noNaN: true }), fc.constantFrom(0, 0.02, 99.96, 100)), { freq: 8 }), window: fc.constantFrom(0, 8_192, 128_000, 200_000, 1_000_000, 1_048_576), supposed: fc.boolean(), auto: fc.boolean(), lent: fc.boolean(),
  model: fc.constantFrom("stub-large", "claude-opus-5-6", "team/large:v2"), level: fc.constantFrom("off", "medium", "xhigh"),
});

test("how full an OmO is, its chat says as the line under its box does, in every width, and nothing where that does not know it or has it cut (#4794)", () => {
  const recorded = (name: string): string => Bun.stripANSI(readFileSync(new URL(`recordings/${name}`, import.meta.url), "utf8"));
  // the line is drawn here as OmO draws it
  expect(recorded("5.1.193-effort-100.txt")).toContain(footer(DRAWN, 100));
  expect(recorded("5.1.195-effort-69.txt")).toContain(footer(DRAWN, 69));
  expect(recorded("5.1.188-working-56.ansi")).toContain(footer({ ...DRAWN, folder: "/home/someone/.cache/nxa-tmp/w/g-omo-q2-1798046377821", branch: "master", middle: [], percent: 30 / 1_280, model: "stub-small" }, 56));
  const known = { model: { id: "stub/stub-large", name: "stub-large" }, effort: "high" };
  fc.assert(fc.property(foot, fc.integer({ min: 24, max: 180 }), fc.boolean(), fc.boolean(), (foot, columns, isWhole, isExtended) => {
    const line = footer(foot, columns), screen = [" The bar says 48K/1M (4.8%) (auto)", "", "─".repeat(columns), "❯ is 48K/1M (4.8%) right?", "─".repeat(columns), line, ...isExtended ? ["(OmO Native) done (100.0%)"] : []].join("\n");
    const { context = null, ...rest } = agentOf("omo")!.runs!(screen, isWhole ? known : null), isTold = foot.percent !== null && foot.window > 0 && line.includes(sizeOf(foot));
    expect<unknown>(rest).toEqual(isWhole ? known : {});
    const isSame = context !== null && Math.abs(leftOf(context) - Math.max(0, 100 - (foot.percent ?? 0))) <= 1 && Math.abs(context.window / foot.window - 1) < 0.05;
    expect([context, isSame]).toEqual([isTold ? context : null, isTold]);
  }), { examples: [[DRAWN, 100, true, true], [DRAWN, 28, false, false], [{ ...DRAWN, percent: null }, 100, true, false], [{ ...DRAWN, folder: "~/work/200K (50.0%)", percent: null }, 100, false, false]] });
  // what it does not know any more is not what it was
  expect(agentOf("omo")!.runs!(`────────\n${footer({ ...DRAWN, percent: null }, 100)}`, null)).toEqual({ context: null });
});
