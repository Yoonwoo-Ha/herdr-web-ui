import { codexBoxShown, codexEditorOpen, CODEX_OWN_SCREEN_MESSAGE } from "./codex.ts";
import { type BoxColumns, type CodexChat, codexChatInFront, codexColumnsOf } from "./codex-side-chat.ts";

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
  /** what a message written in the chat `chat` is told where the keys go to the other one; null where they do not, or nothing says */
  readonly otherChat: (screen: string, chat: CodexChat | undefined) => string | null;
  /** whether an editor of the agent's has the keys though its box still shows, on every system */
  readonly editing: (screen: string) => boolean;
  /** what a send is told where it does not */
  readonly refusal: string;
}

const OTHER_CODEX_CHAT: Readonly<Record<CodexChat, string>> = {
  main: "Codex's side chat is in front in the terminal. Switch to the main chat there (ctrl+/), then send.",
  side: "Codex's side chat is not in front in the terminal anymore. Check the conversation, then send.",
};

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
    otherChat: (screen, chat) => chat !== undefined && (codexChatInFront(screen) ?? chat) !== chat ? OTHER_CODEX_CHAT[chat] : null,
    // beside a side chat each column has a box and rows of its own
    editing: (screen) => { const { main, side } = codexColumnsOf(screen); return [screen, main, side].some(codexEditorOpen); },
    refusal: CODEX_OWN_SCREEN_MESSAGE,
  },
};

export const boxOnScreen = (agent: string | null | undefined): OwnBox | undefined =>
  agent != null && Object.hasOwn(OWN_BOXES, agent) ? OWN_BOXES[agent] : undefined;
