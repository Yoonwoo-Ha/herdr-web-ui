import { codexBoxShown, CODEX_OWN_SCREEN_MESSAGE } from "./codex.ts";

interface OwnBox {
  /**
   * whether the live screen ends with the agent's own input box. `holds`: whether what stands there is the text we typed,
   * asked where a list of the agent's looks the same; without it that is no box
   */
  readonly shown: (screen: string, holds?: () => boolean) => boolean;
  /** what a send is told where it does not */
  readonly refusal: string;
}

/**
 * The agents whose own input box is looked for on the live screen before each write on Windows, which does not say what
 * reads a console's keys (target-guard.ts createTargetWriter). Claude's writes always look at its box (claudeInputReady).
 */
const OWN_BOXES: Readonly<Record<string, OwnBox>> = {
  codex: { shown: codexBoxShown, refusal: CODEX_OWN_SCREEN_MESSAGE },
};

export const boxOnScreen = (agent: string | null | undefined): OwnBox | undefined =>
  agent != null && Object.hasOwn(OWN_BOXES, agent) ? OWN_BOXES[agent] : undefined;
