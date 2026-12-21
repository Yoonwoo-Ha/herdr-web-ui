import { expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { cliModelLists } from "../agents/agent-model-cli.ts";
import { ModelChangeFailed, ModelChangeUnconfirmed } from "../agents/common/model-control.ts";
import { startScreenMetadata } from "../agents/common/start-screen.ts";
import { agyChoices, agyModelControl, type AgyModelSources } from "./agy-model.ts";

const fixture = (name: string) => readFileSync(new URL(`../fixtures/${name}`, import.meta.url), "utf8");
// Agy 1.5.32 with a Gemini API key and no account: what `agy models` printed, and its screen as recorded with its own
// `/effort` panel open (Gemini 3.1 Pro, low), after `/effort high`, after `/model gemini-4-carbon`, and after two
// commands it refused (`/effort xhigh` on a model without that level, `/model nosuchmodel`)
const LISTED = cliModelLists.agy.parse(fixture("agy-models-1.5.32.txt"));
const screen = (state: string) => fixture(`agy-model-1.5.32-${state}.txt`);

/** Agy in a pane as recorded: each line typed into it is answered with the next screen, and its status row is read off the one showing. */
function recordedAgy(screens: readonly string[], overrides: Partial<AgyModelSources> = {}) {
  const typed: string[] = [];
  const sources: AgyModelSources = {
    offered: async () => LISTED,
    reported: async () => {
      const row = startScreenMetadata("agy-transcript", screen(screens[Math.min(typed.length, screens.length - 1)]!));
      if (row.model === null) throw new Error("the status row names no model");
      return { model: row.model, effort: row.reasoning_effort };
    },
    type: async (text) => { typed.push(text); return null; },
    confirmMs: 0,
    ...overrides,
  };
  return { control: agyModelControl(sources), typed };
}

const MODELS = [
  ["gemini-4-neon", "Gemini 4 Neon", "low medium high xhigh"],
  ["gemini-4-carbon", "Gemini 4 Carbon", "low medium high"],
  ["gemini-4-hydrogen", "Gemini 4 Hydrogen", "low medium high xhigh"],
  ["gemini-4-argon", "Gemini 4 Argon", "low medium high"],
  ["gemini-3.8-flash", "Gemini 3.8 Flash", "low medium high"],
  ["gemini-3.7-flash", "Gemini 3.7 Flash", "low medium high"],
  ["gemini-3.6-flash", "Gemini 3.6 Flash", "low medium high"],
  ["gemini-3.1-pro", "Gemini 3.1 Pro", "low high"],
] as const;

it("offers each model of Agy's own list once, by the slug /model takes and the name its status row gives it, with its levels in order", () => {
  expect(LISTED).toHaveLength(25);
  expect([...agyChoices(LISTED)].map(([id, { choice, levels }]) => [id, choice.id, choice.label, levels.join(" ")])).toEqual(MODELS.map(([id, name, levels]) => [id, id, name, levels]));
});

it("takes a row for a level only where its name and its slug both end in it, and leaves out a name two slugs share and a slug two names share", () => {
  const choices = agyChoices([
    { id: "orchestrator-carbon", label: "Orchestrator (Carbon)" }, { id: "custom", label: "My Model (High)" }, { id: "solo", label: "Solo" },
    { id: "a-high", label: "Twin (High)" }, { id: "b-low", label: "Twin (Low)" }, { id: "b-high", label: "Twin (High)" },
    { id: "x-high", label: "One (High)" }, { id: "x-low", label: "Other (Low)" },
  ]);
  expect([...choices.values()].map(({ choice, levels }) => [choice.label, choice.id, levels])).toEqual([
    ["Orchestrator (Carbon)", "orchestrator-carbon", []], ["My Model (High)", "custom", []], ["Solo", "solo", []],
  ]);
});

it("resolves Agy's status against the same list it presents, even at a cache boundary", async () => {
  let asks = 0;
  const { control } = recordedAgy(["model-set-60"], { offered: async () => ++asks === 1 ? LISTED : null });
  expect((await control.read())?.current.model).toBe("gemini-4-neon");
  expect(asks).toBe(1);
});

it("types Agy's own /effort and /model with a slug, and takes a change only once its status row names it (Agy 1.5.32)", async () => {
  const { control, typed } = recordedAgy(["effort-panel-120", "effort-set-120", "model-set-120"]);
  // read with Agy's own panel open, which leaves the row's left side blank
  expect(await control.read()).toEqual({
    via: "agy",
    models: MODELS.map(([id, label]) => ({ id, label })),
    efforts: ["low", "high"].map((level) => ({ id: level, label: level })),
    current: { model: "gemini-3.1-pro", effort: "low" },
  });
  await control.change({ effort: "high" });
  expect((await control.read())?.current).toEqual({ model: "gemini-3.1-pro", effort: "high" });
  await control.change({ model: "gemini-4-carbon" });
  // Agy set the level of the model it switched to itself, and that model's own levels are offered now
  const after = await control.read();
  expect([after?.current, after?.efforts.map(({ id }) => id)]).toEqual([{ model: "gemini-4-carbon", effort: "medium" }, ["low", "medium", "high"]]);
  expect(typed).toEqual(["/effort high", "/model gemini-4-carbon"]);
});

it("does not take a change Agy answered with why not: its status row stays as it was", async () => {
  const level = recordedAgy(["model-set-120", "effort-refused-120"]);
  expect(await level.control.change({ effort: "xhigh" }).catch((error: unknown) => error))
    .toEqual(new ModelChangeUnconfirmed("Antigravity did not confirm the change; check its terminal"));
  const model = recordedAgy(["model-set-120", "model-refused-120"]);
  expect(await model.control.change({ model: "gemini-4-neon" }).catch((error: unknown) => error))
    .toEqual(new ModelChangeUnconfirmed("Antigravity did not confirm the change; check its terminal"));
  expect([level.typed, model.typed, (await model.control.read())?.current]).toEqual([["/effort xhigh"], ["/model gemini-4-neon"], { model: "gemini-4-carbon", effort: "medium" }]);
});

it("types nothing for what the status row names already, for a model Agy does not list, or where the pane is not at rest", async () => {
  const { control, typed } = recordedAgy(["model-set-60"]);
  expect((await control.read())?.current).toEqual({ model: "gemini-4-neon", effort: "xhigh" });
  await control.change({ model: "gemini-4-neon" });
  await control.change({ effort: "xhigh" });
  // a name is no choice, though the status row gives one: only a slug of the list is ever typed
  for (const unlisted of ["gemini-9", "Gemini 4 Neon"]) {
    expect(await control.change({ model: unlisted }).catch((error: unknown) => error)).toEqual(new ModelChangeFailed("Antigravity does not offer that model now"));
  }
  expect(typed).toEqual([]);
  const busy = recordedAgy(["effort-set-60"], { type: async () => ({ code: "busy", message: "The agent is not at its prompt." }) });
  expect(await busy.control.change({ effort: "high" }).catch((error: unknown) => error)).toEqual(new ModelChangeFailed("Antigravity is busy: pick again once it is at its prompt"));
});

it("reports a model its list lacks by the name the status row gives it, with no levels to pick", async () => {
  const { control } = recordedAgy(["model-set-60"], { offered: async () => LISTED.filter(({ id }) => !id.startsWith("gemini-4-neon")) });
  const state = await control.read();
  expect([state?.models.length, state?.current, state?.efforts]).toEqual([7, { model: "Gemini 4 Neon", effort: "xhigh" }, []]);
});

it("leaves the pick to Agy's terminal where it listed nothing or its status row names no model, and types nothing there", async () => {
  expect(await recordedAgy(["effort-set-120"], { offered: async () => null }).control.read()).toBeNull();
  const unread = recordedAgy(["effort-set-120"], { reported: async () => { throw new Error("a custom status line"); } });
  expect(await unread.control.read()).toBeNull();
  expect(await unread.control.change({ model: "gemini-4-carbon" }).catch((error: unknown) => error))
    .toEqual(new ModelChangeFailed("Ovis could not read Antigravity's status row: change the model in its terminal with /model"));
  expect(unread.typed).toEqual([]);
});
