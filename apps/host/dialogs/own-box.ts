import { codexBoxShown, CODEX_OWN_SCREEN_MESSAGE } from "./codex.ts";
import { type BoxColumns, codexColumnsOf } from "./codex-side-chat.ts";

interface OwnBox {
  /** the live screen by its columns, where the agent can draw a second one with a box of its own (Codex's Side Chat) */
  readonly columns: (screen: string) => BoxColumns;
  /**
   * whether a column ends with the agent's own input box, on a screen of one column too. `holds`: whether what stands
   * there is the text we typed, asked where a list of the agent's looks the same; without it that is no box
   */
  readonly drawn: (column: string, holds?: () => boolean) => boolean;
  /** whether the live screen has the agent's main input box, and the keys go there */
  readonly shown: (screen: string, holds?: () => boolean) => boolean;
  /** what a send is told where it does not */
  readonly refusal: string;
}

/**
 * The agents whose own input box is looked for on the live screen before each write on Windows, which does not say what
 * reads a console's keys (target-guard.ts createTargetWriter). Claude's writes always look at its box (claudeInputReady).
 */
const OWN_BOXES: Readonly<Record<string, OwnBox>> = {
  codex: {
    columns: codexColumnsOf,
    drawn: codexBoxShown,
    shown: (screen, holds) => {
      const { main, front } = codexColumnsOf(screen);
      return front === "main" && codexBoxShown(main, holds);
    },
    refusal: CODEX_OWN_SCREEN_MESSAGE,
  },
};

export const boxOnScreen = (agent: string | null | undefined): OwnBox | undefined =>
  agent != null && Object.hasOwn(OWN_BOXES, agent) ? OWN_BOXES[agent] : undefined;
