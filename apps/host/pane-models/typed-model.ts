/**
 * The model and effort of an agent that takes no change as data. A change is the agent's own `/model <argument>` or
 * `/effort <level>`, typed safely into a pane at rest (type-command.ts), and it counts only once the agent reported it
 * back (`reported`), within CONFIRM_MS. What it reports already is not typed again: a value that stood before the
 * command could not tell its answer apart. Claude Code (claude-model.ts) and Antigravity (agy-model.ts) change so.
 */
import { homedir } from "node:os";
import type { ModelChange, PaneModelChoice, PaneModelSelection, PaneModelState, PaneModelVia } from "../../../packages/protocol/pane-model.ts";
import { coreConnection } from "../herdr-core/runtime.ts";
import { ModelChangeFailed, ModelChangeUnconfirmed, selectableModels, type CommandRefusal, type ModelControl } from "../agents/common/model-control.ts";

/** how long the agent has to report a change back before the picker says it is not confirmed */
const CONFIRM_MS = 8_000;
const POLL_MS = 250;
/** how long a list an agent gave is kept, and one it did not give: settings or an update may change it */
const KEPT_MS = 10 * 60_000, MISSED_MS = 30_000;
const ASK_SECONDS = 20;
/** hc's own wait for the answer, past the program's: its default (10 s) would give up before the program does */
const ASK_CALL_MS = (ASK_SECONDS + 5) * 1000;

/**
 * What an agent's CLI prints for `argv`, run in the home folder through hc as Ovis starts every agent, with `input`
 * written to it; null where it did not start or did not end in time.
 */
export async function askCli(argv: string[], input?: string): Promise<string | null> {
  const ran = await coreConnection().call("machine.exec", {
    argv, cwd: homedir(), ...(input !== undefined && { input: Buffer.from(input).toString("base64") }), timeout: ASK_SECONDS,
  }, ASK_CALL_MS).catch(() => null);
  return ran && !ran.timed_out ? Buffer.from(ran.stdout, "base64").toString("utf8") : null;
}

/** An agent's own list, asked once and kept a while (KEPT_MS; a missed answer only MISSED_MS). */
export function keptList<T>(own: () => Promise<T | null>): (now?: number, ask?: () => Promise<T | null>) => Promise<T | null> {
  let asked: { ask: () => Promise<T | null>; at: number; until: number; list: Promise<T | null> } | null = null;
  return (now = Date.now(), ask = own) => {
    if (asked?.ask === ask && asked.at <= now && now < asked.until) return asked.list;
    const list: Promise<T | null> = ask().then((answer) => {
      // no answer is asked again sooner
      if (answer === null && asked?.list === list) asked.until = now + MISSED_MS;
      return answer;
    });
    asked = { ask, at: now, until: now + KEPT_MS, list };
    return list;
  };
}

/** One model of an agent's list: the choice the picker shows, whose id the agent's own `/model` takes, and its levels. */
export interface TypedChoice {
  choice: PaneModelChoice;
  levels: readonly string[];
}

export interface TypedModelSources {
  readonly via: PaneModelVia;
  /** the agent, as the person who picked reads it */
  readonly agent: string;
  /** the agent's own list by each choice's id, or null where it gave none */
  offered(): Promise<ReadonlyMap<string, TypedChoice> | null>;
  /** the model and effort the agent reports now, by the choices' ids; rejects where that cannot be read */
  reported(choices?: ReadonlyMap<string, TypedChoice> | null): Promise<PaneModelSelection>;
  /** types one line of the agent's own into the pane, or the refusal where it is not at rest at an empty prompt */
  type(text: string, change: ModelChange): Promise<CommandRefusal | null>;
  /**
   * Answers the agent's confirmation of a switch to `label` through its prompt card, only the dialog `card` (any, while
   * null): the card answered and whether that answer was final, or null where no such dialog shows.
   */
  confirm?(label: string, card: string | null): Promise<{ card: string; answered: boolean } | null>;
  /** the agent's latest refusal of a change as of the last `reported`, by an id of its own, or null: only a new one answers this change */
  refusal?(): { readonly id: string; readonly text: string } | null;
  readonly confirmMs?: number;
  /** what a pick is answered with where nothing could be read to confirm it against */
  readonly unread: string;
  /**
   * The agent's report answers at once (a screen, not a file being written): where it was never read, there is
   * nothing to pick against, and the terminal is the place to pick.
   */
  readonly reportsAtOnce?: true;
}

/** The model controls of an agent in a terminal pane that takes its own typed commands, from its sources. */
export function typedModelControl(sources: TypedModelSources): ModelControl {
  const { agent } = sources;
  /** why nothing was typed, in the words of the person who picked */
  const notTyped: Record<string, string> = {
    busy: `${agent} is busy: pick again once it is at its prompt`,
    waiting_human: `${agent} waits for an answer in its terminal`,
    taken_over: `${agent}'s input box holds text: send or clear it first`,
  };
  // a read that is not ready yet (ConversationReadPending) says nothing of the change, nor takes back what the last
  // read that answered gave (a change it confirmed, read again right after)
  let last: PaneModelSelection | null = null;
  const reported = (choices: ReadonlyMap<string, TypedChoice> | null) =>
    sources.reported(choices).then((now) => (last = now), () => null);
  return selectableModels({
    read: async (): Promise<PaneModelState | null> => {
      const offered = await sources.offered();
      // a list the agent did not give (it did not start, or did not answer in time) leaves its terminal the place to
      // pick: it is asked again once MISSED_MS passed, and the pill reads again as the pane moves
      if (offered === null) return null;
      const read = await reported(offered) ?? last;
      if (read === null && sources.reportsAtOnce) return null;
      // a report not read yet names no model in force: the list stands without one
      const now = read ?? { model: null, effort: null };
      const levels = now.model === null ? [] : offered.get(now.model)?.levels ?? [];
      const models = [...offered.values()].map(({ choice }) => choice);
      return { via: sources.via, models, efforts: levels.map((level) => ({ id: level, label: level })), current: now };
    },
    change: async (change: ModelChange): Promise<void> => {
      const offered = await sources.offered();
      const choice = "model" in change ? offered?.get(change.model) : undefined;
      if ("model" in change && choice === undefined) throw new ModelChangeFailed(`${agent} does not offer that model now`);
      const asked = "model" in change ? change.model : change.effort;
      const says = (now: PaneModelSelection | null) => now !== null && ("model" in change ? now.model : now.effort) === asked;
      // a value read after the command can confirm it only against one read before it
      const before = await reported(offered);
      if (before === null) throw new ModelChangeFailed(sources.unread);
      if (says(before)) return;
      const refused = await sources.type("model" in change ? `/model ${change.model}` : `/effort ${change.effort}`, change);
      // the report `type` read last, right before the line went: a refusal the agent wrote until then is none of this change
      const refusedBefore = sources.refusal?.()?.id;
      const throwRefusal = () => {
        const refusal = sources.refusal?.();
        if (refusal && refusal.id !== refusedBefore) throw new ModelChangeFailed(`${agent} refused the change: ${refusal.text}`);
      };
      // the line may have gone: one look for the agent's answer to it, and it is never typed again
      if (refused?.code === "unconfirmed") {
        if (says(await reported(offered))) return;
        throwRefusal();
        throw new ModelChangeUnconfirmed(`${agent} may have taken the change; check its terminal`);
      }
      if (refused) throw new ModelChangeFailed(notTyped[refused.code] ?? refused.message);
      const deadline = Date.now() + (sources.confirmMs ?? CONFIRM_MS);
      // the confirmation dialog this pick saw first, and whether it is settled: answered, or gone unanswered (the
      // person answered it in the terminal: a dialog that shows after that is theirs, not this pick's)
      let card: string | null = null;
      let settled = false;
      // the last look found the dialog still open, unanswered: only then does the terminal still ask
      let asking = false;
      for (;;) {
        if (says(await reported(offered))) return;
        throwRefusal();
        if (!settled && choice && sources.confirm) {
          const seen = await sources.confirm(choice.choice.label, card);
          settled = seen === null ? card !== null : seen.answered;
          asking = seen !== null && !seen.answered;
          if (seen !== null) card = seen.card;
          if (seen?.answered) continue; // delivery is not proof that the agent applied the change
        }
        if (Date.now() >= deadline) throw new ModelChangeUnconfirmed(asking
          ? `${agent} asks you to confirm the model switch in its terminal`
          : `${agent} did not confirm the change; check its terminal`);
        await Bun.sleep(POLL_MS);
      }
    },
  });
}
