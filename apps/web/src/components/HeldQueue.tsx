import type { RefObject } from "react";
import { ChevronRight, Clock, X } from "lucide-react";
import { messageQueues, type HeldMessage } from "../lib/messageQueue.ts";
import { MAX_COMPOSER_CHARS } from "../lib/compose.ts";
import { heldOpenOnFocus } from "../lib/heldRows.ts";
import { useT } from "../lib/i18n.ts";
import { cn } from "./ui/cn.ts";
import { frameClasses, framePanelClasses } from "./ui/Frame.tsx";

export type HeldRowNote = { owner: string; id: string; text: string };

/** A refused Send now's note per pane, kept outside any mount: it is there when the user comes back. */
export const heldRowNotes = new Map<string, HeldRowNote>();

export interface HeldQueueProps {
  queueOwner: string;
  queued: readonly HeldMessage[];
  inert: boolean;
  /** Chat cannot send to this conversation: what was held stays to be read, copied and discarded */
  readOnly: boolean;
  readyForQueue: boolean;
  heldFold: boolean;
  heldHidden: boolean;
  heldToggle: boolean;
  setHeldToggle: (node: HTMLButtonElement | null) => void;
  setHeldOpened: (opened: boolean | ((opened: boolean) => boolean)) => void;
  heldListRef: RefObject<HTMLOListElement | null>;
  connected: boolean;
  held: boolean;
  secretActive: boolean;
  heldByOpenQueue: boolean;
  queueSending: string | null;
  setQueueSending: (id: string | null) => void;
  sendingRef: RefObject<boolean>;
  queueError: HeldRowNote | null;
  setQueueError: (note: HeldRowNote | null) => void;
  sendComposerText: (text: string) => false | Promise<true | string>;
}

/** The chat lens's held messages, each edited, sent now or discarded on its own. */
export function HeldQueue({ queueOwner, queued, inert, readOnly, readyForQueue, heldFold, heldHidden, heldToggle, setHeldToggle, setHeldOpened, heldListRef, connected, held, secretActive, heldByOpenQueue, queueSending, setQueueSending, sendingRef, queueError, setQueueError, sendComposerText }: HeldQueueProps) {
  const t = useT();
  const queueStore = messageQueues;
  return (
        <section
          className={cn(
            "composer-queue",
            frameClasses("flex-[0_1_auto] min-h-[var(--control-h)] mb-[var(--space-2)]", { radius: "lg" }),
            readyForQueue && "is-ready",
            heldHidden && "is-folded",
          )}
          aria-label={t("Queued messages")}
          inert={inert || undefined}
        >
          {(() => {
            const caption = <>
              <span className={cn("composer-queue-mark inline-flex flex-none [&_svg]:w-[1em] [&_svg]:h-[1em]", readyForQueue && "text-accent")} aria-hidden="true"><Clock /></span>
              <span className="composer-queue-caption">
                {!readOnly && <>{t(readyForQueue ? "Held message — review and send" : "Held until the agent is ready")} · </>}
                <>{queued.length === 1 ? t("{n} message", { n: 1 }) : t("{n} messages", { n: queued.length })}</>
              </span>
            </>;
            return <div className={`composer-queue-heading flex-none flex items-center gap-[var(--space-1)] px-[var(--space-2)] py-[var(--space-1)] text-meta ${readyForQueue ? "text-text" : "text-text-dim"}`}>
              <strong className="visually-hidden">{t("Queued messages ({n})", { n: queued.length })}</strong>
              {heldToggle
                ? <button type="button" className="composer-queue-toggle flex items-center gap-[var(--space-1)] w-full min-h-[var(--bar-control-h)] [@media(pointer:coarse)]:min-h-[var(--touch-target)] p-0 border-0 bg-transparent text-inherit text-left cursor-pointer touch-manipulation hover-fine:hover:text-text focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--ring-offset)] focus-visible:rounded-sm" ref={setHeldToggle} aria-expanded={!heldHidden} aria-controls={`queued-list-${queueOwner}`}
                    onClick={() => { setHeldOpened(heldHidden); }}>
                    {caption}
                    <span className={`composer-queue-toggle-caret inline-flex flex-none ml-auto [&_svg]:w-[var(--fs-md)] [&_svg]:h-[var(--fs-md)] ${heldHidden ? "[transform:none]" : "[transform:rotate(90deg)]"}`} aria-hidden="true"><ChevronRight /></span>
                  </button>
                : caption}
            </div>;
          })()}
          {queueStore.isUnsaved(queueOwner) && <p className="composer-queue-error m-0 px-[var(--space-2)] pb-[var(--space-1)] text-text text-meta" role="status">{t("Queue could not be saved. Keep this tab open or copy the messages before reloading.")}</p>}
          <ol className={cn("composer-queue-list m-0 p-0 list-none focus:outline-none", heldHidden ? "hidden" : framePanelClasses("flex-[0_1_auto] min-h-0 max-h-[calc(2.5*(var(--control-h)+2*var(--space-2)))] [@media(pointer:coarse)]:max-h-[calc(2.5*(var(--touch-target)+2*var(--space-2)))] overflow-y-auto divide-y divide-border-hairline", { radius: "lg" }))} id={`queued-list-${queueOwner}`} ref={heldListRef} tabIndex={-1}
            onFocus={() => { setHeldOpened((opened) => heldOpenOnFocus(heldFold, opened)); }}>
          {queued.map((message, index) => <li className="composer-queue-item relative grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-[var(--space-2)] py-[var(--space-2)] px-[var(--space-3)]" key={message.id}>
            <label className="visually-hidden" htmlFor={`queued-${message.id}`}>{t("Message {n}", { n: index + 1 })}</label>
            <textarea
              id={`queued-${message.id}`}
              className="composer-queue-text min-h-[calc(2lh+2*var(--space-1))] supports-[field-sizing:content]:min-h-0 max-h-[calc(4lh+2*var(--space-1))] [@media(max-width:480px)]:max-h-[calc(2lh+2*var(--space-1))] [field-sizing:content] py-[var(--space-1)] px-0 resize-none [border:var(--hairline)_solid_transparent] rounded-sm bg-transparent text-text-strong [font-family:inherit] [line-height:inherit] text-sm focus-visible:px-[var(--space-2)] focus-visible:border-accent focus-visible:bg-input focus-visible:outline-none"
              value={message.text}
              rows={Math.min(4, message.text.split("\n").length)}
              aria-label={t("Queued message {n}", { n: index + 1 })}
              maxLength={MAX_COMPOSER_CHARS}
              disabled={queueStore.isSending(message.id)}
              readOnly={readOnly}
              spellCheck autoCapitalize="sentences" autoCorrect="on"
              onChange={(event) => { queueStore.edit(queueOwner, message.id, event.target.value); }}
            />
            <div className="composer-queue-actions flex gap-[var(--space-1-5)]">
              {!readOnly && <button type="button" className={cn("btn composer-queue-send h-[var(--bar-control-h)] min-h-[var(--bar-control-h)] [@media(max-width:480px)]:min-h-[var(--touch-target)] px-[var(--space-2-5)] text-meta", readyForQueue && "btn-primary")}
                disabled={!connected || held || secretActive || queueSending !== null || queued.some((item) => queueStore.isSending(item.id)) || heldByOpenQueue || message.text.trim().length === 0}
                title={heldByOpenQueue ? t("Codex has a question open in the terminal: answer it above first") : undefined}
                onClick={() => {
                  if (sendingRef.current || !queueStore.beginSend(queueOwner, message.id)) return;
                  sendingRef.current = true;
                  const owner = queueOwner;
                  setQueueSending(message.id); setQueueError(null); heldRowNotes.delete(owner);
                  void Promise.resolve(sendComposerText(message.text))
                    .then((result) => {
                      if (result === true) { queueStore.remove(owner, message.id); }
                      else setQueueError({ owner, id: message.id, text: typeof result === "string" ? result : t("Not sent. Reconnect and try again.") });
                    })
                    .catch(() => setQueueError({ owner, id: message.id, text: t("Not confirmed. Check the terminal before sending again.") }))
                    .finally(() => { queueStore.endSend(owner, message.id); sendingRef.current = false; setQueueSending(null); });
                }}>{t("Send now")}</button>}
              <button type="button" className="btn btn-ghost composer-queue-discard h-[var(--bar-control-h)] min-h-[var(--bar-control-h)] px-[var(--space-2-5)] text-text-dim text-meta [@media(max-width:480px)]:inline-grid [@media(max-width:480px)]:place-items-center [@media(max-width:480px)]:w-[var(--touch-target)] [@media(max-width:480px)]:min-h-[var(--touch-target)] [@media(max-width:480px)]:px-0 [&_svg]:hidden [@media(max-width:480px)]:[&_svg]:block [@media(max-width:480px)]:[&_svg]:w-[var(--fs-lg)] [@media(max-width:480px)]:[&_svg]:h-[var(--fs-lg)]" disabled={queueStore.isSending(message.id)}
                onClick={() => { queueStore.remove(queueOwner, message.id); }}>
                <span className="composer-queue-discard-text [@media(max-width:480px)]:absolute [@media(max-width:480px)]:w-px [@media(max-width:480px)]:h-px [@media(max-width:480px)]:overflow-hidden [@media(max-width:480px)]:[clip-path:inset(50%)] [@media(max-width:480px)]:whitespace-nowrap">{t("Discard")}</span><X aria-hidden="true" />
              </button>
            </div>
            {queueError?.owner === queueOwner && queueError.id === message.id && <p className="composer-queue-error col-span-full m-0 text-status-blocked text-meta" role="status">{queueError.text}</p>}
          </li>)}
          </ol>
        </section>
  );
}
