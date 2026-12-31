import { type ReactNode, useLayoutEffect } from "react";
import { MessageCircle, SquareTerminal } from "lucide-react";
import type { Pane } from "../../../../packages/wire/v1.ts";
import { enter } from "../go.ts";
import { useKey, written } from "../keys.ts";
import { Mark, SMALL } from "../parts.tsx";
import { use } from "../used.ts";
import { type Ends, Frame } from "./frame.tsx";
import { t } from "./words.ts";

/** Another agent, as the screen of the pane finds it: `shell`, once only its terminal is left; `face`, the one it shows. */
export interface Beside { /** `address|pane`. */ key: string; pane: Pane; /** Somebody is in it. */ on: boolean; where: string; shell: boolean; face: string; /** It shows that one, and is opened at it from now on. */ turns: (face: string) => void; draw: (face: string) => ReactNode }

/** What turns each of them to one of its faces, by its `key`: a link or its chat may lead to the other one. */
export const turnsOf = new Map<string, (face: string) => void>();

/** One that is only shown around the tab in front, with its chat or its terminal. In herdr it stays where it is. */
export function AgentBox({ beside: { key, pane, on, where, shell, face, turns, draw }, ends }: { beside: Beside; ends: Ends }) {
  const other = face === "terminal" ? "" : "terminal", Icon = other ? SquareTerminal : MessageCircle, label = t.toFace[other ? "terminal" : "chat"];
  /** The keyboard goes along to the other face with who is in it, but for one that pressed the button with a key: a second Enter leads back, and does not answer what an agent asks in the terminal. */
  const turn = (to: string, byKey = false): void => { if (to === face || shell) return; if (on) enter(key, byKey, true); turns(to); };
  useLayoutEffect(() => { turnsOf.set(key, turn); return () => { turnsOf.delete(key); }; });
  useKey("face", on && !shell ? () => turn(other) : undefined);
  return <Frame icon={Icon} name={pane.title} on={on} place={<span className="font-sans">{where}</span>} {...ends} before={ends.before || <span className="mr-1 flex-none"><Mark agent={pane.agent} size={14} /></span>}
    tools={!shell && <button type="button" {...use("box_agent_face")} className={SMALL} aria-label={label} title={on ? written("face", label) : label} onClick={({ detail }) => turn(other, detail === 0)}><Icon size={14} /></button>}>
    <div data-agent-box={key} className="flex min-h-0 flex-1 flex-col">{draw(face)}</div>
  </Frame>;
}
