import { Bot } from "lucide-react";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { Pane } from "../../../../packages/wire/v1.ts";
import { type BoxProps, Frame } from "../box/frame.tsx";
import { t } from "../box/words.ts";
import type { Sent } from "../outbox.ts";
import { isOn } from "../pcs.ts";
import { ChatBox, useOfPc } from "./chat.tsx";
import type { Acts } from "./entries.tsx";
import { Reaches } from "./reaches.tsx";
import { ChatReader } from "./reader.ts";
import { goesOn, Stands, useShown } from "./task.tsx";

/** So long until its next words are looked for while it works: nothing says that they are there. */
const PAUSE_MS = 2_000;
/** Nobody writes to it here. */
const NOTHING: readonly Sent[] = [], NONE: Acts = { forget: () => {}, recorded: () => {}, showed: () => {}, again: null, edit: () => {}, now: null, terminal: null };

/** What a helper of the pane's agent was told and what it says and does, as in a chat. */
export function HelperBox({ pc, pane, at, covered, ends }: BoxProps & { at: string }) {
  const { address } = pc, connected = pc.connection === "live", asks = useShown() && connected && !covered;
  const reader = useMemo(() => new ChatReader(address, pane.id, at), [address, pane.id, at]);
  const task = useSyncExternalStore(reader.subscribe, () => reader.view()?.task), failed = useSyncExternalStore(reader.subscribe, reader.failed);
  // nobody knows what it does by now where its PC did not say it, as once the pane is in another conversation
  const runs = task !== undefined && goesOn(task) && !failed, began = task?.began;
  useEffect(() => { if (asks) void reader.read(); }, [reader, asks, pane.chat, pane.status, pane.background]);
  useEffect(() => {
    if (!asks || !runs) return;
    let over = false, timer: ReturnType<typeof setTimeout>;
    const wait = (): void => { if (!over) timer = setTimeout(() => { void reader.read().then(wait); }, PAUSE_MS); };
    wait();
    return () => { over = true; clearTimeout(timer); };
  }, [reader, asks, runs]);
  const itself = useMemo((): Pane => ({ ...pane, status: runs ? "working" : "done", background: undefined, since: began ?? undefined }), [pane, runs, began]);
  return <Frame icon={Bot} name={task?.title ?? t.helper} place={task && !failed && isOn(pc) && <span className="font-sans tabular-nums"><Stands of={task} /></span>} {...ends}>
    <div className="flex min-h-0 flex-1 flex-col max-wide:[--over:env(safe-area-inset-bottom,0px)]"><Reaches pc={pc} pane={itself}>
      <ChatBox reader={reader} pc={useOfPc(pc)} pane={itself} sent={NOTHING} carded={undefined} act={NONE} drafts={null} draftKey={`${address}|${pane.id}|${at}`} front={false} inSight={!covered} offer={undefined} ends={undefined} />
    </Reaches></div>
  </Frame>;
}
