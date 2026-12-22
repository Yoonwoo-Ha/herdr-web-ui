import type { PaneView } from "./actions.ts";
import type { DefaultView } from "./settings-model.ts";

export function defaultLens(hasAgent: boolean | null, defaultView: DefaultView, coarse: boolean): PaneView {
  if (defaultView === "chat") return hasAgent !== false ? "chat" : "terminal";
  if (defaultView === "terminal") return "terminal";
  return hasAgent !== false && coarse ? "chat" : "terminal";
}

export function chatComposerMounted(state: {
  presented: boolean;
  paneId: string | null;
  chatMounted: boolean;
  secretActive: boolean;
  observing: boolean;
  ended: boolean;
}): boolean {
  return state.presented && state.paneId !== null && state.chatMounted && !state.secretActive && !state.observing && !state.ended;
}

/**
 * An agent that starts in a shell, or one that exits, leaves the pane on the
 * lens it was showing: re-deriving it turned a split's terminal into a chat while it was in use.
 * `chat`: a project's Collie (lib/collie.ts) opens in Chat whatever the default says.
 */
export class PaneLenses {
  private readonly settled = new Map<string, PaneView>();
  constructor(private readonly defaultView: DefaultView) {}

  of(key: string, hasAgent: boolean | null, coarse: boolean, chat = false): PaneView {
    const settled = this.settled.get(key);
    if (settled !== undefined) return settled;
    const lens = chat ? "chat" : defaultLens(hasAgent, this.defaultView, coarse);
    if (hasAgent !== null) this.settled.set(key, lens);
    return lens;
  }

  peek(key: string, hasAgent: boolean | null, coarse: boolean, chat = false): PaneView {
    return this.settled.get(key) ?? (chat ? "chat" : null) ?? defaultLens(hasAgent, this.defaultView, coarse);
  }

  startedAgent(key: string, coarse: boolean): void {
    this.settled.set(key, defaultLens(true, this.defaultView, coarse));
  }
}
