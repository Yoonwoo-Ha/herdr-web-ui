import { type ReactNode, useState } from "react";
import { MessageCircle, SquareTerminal } from "lucide-react";
import type { Pane } from "../../protocol/v1.ts";
import { Mark, SMALL } from "../parts.tsx";
import { type Ends, Frame } from "./frame.tsx";
import { t } from "./words.ts";

/** Another agent, as the screen of the pane finds it: `shell`, once only its terminal is left; `face`, the one it is opened at. */
export interface Beside { /** `address|pane`. */ key: string; pane: Pane; where: string; shell: boolean; face: string; /** It is opened at that one from now on. */ turns: (face: string) => void; draw: (face: string) => ReactNode }

/** One that is only shown around the tab somebody is in, with its chat or its terminal. In herdr it stays where it is. */
export function AgentBox({ beside: { key, pane, where, shell, face: first, turns, draw }, ends }: { beside: Beside; ends: Ends }) {
  const [face, setFace] = useState(first), shown = shell ? "terminal" : face, other = shown === "terminal" ? "" : "terminal", Icon = other ? SquareTerminal : MessageCircle, label = t.toFace[other ? "terminal" : "chat"];
  return <Frame icon={Icon} name={pane.title} place={<span className="font-sans">{where}</span>} {...ends} before={ends.before || <span className="mr-1 flex-none"><Mark agent={pane.agent} size={14} /></span>}
    tools={!shell && <button type="button" className={SMALL} aria-label={label} title={label} onClick={() => { setFace(other); turns(other); }}><Icon size={14} /></button>}>
    <div data-agent-box={key} className="flex min-h-0 flex-1 flex-col">{draw(shown)}</div>
  </Frame>;
}
