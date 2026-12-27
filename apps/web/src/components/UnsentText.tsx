/**
 * Recover unsent text (a pane's menu, only while there is some): the text panes of an earlier herdr
 * left behind when herdr was replaced and gave their pane IDs out again (lib/paneLifetime.ts). Each
 * one says its PC, pane and kind, and is plain text: Put in message box adds it to the message box
 * of the pane the list was opened from, Copy puts it on the clipboard, Discard removes it: for the undo window
 * (lib/paneLifetime.ts) that button reads Undo in the same place and puts the record back, then the row is gone for
 * good. Nothing here is ever sent. Slack's Drafts list is the model: unsent text kept apart, opened by the user.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";
import { copyText } from "../../../../next/bridge/lib/clipboard.ts";
import { useT } from "../lib/i18n.ts";
import { useNow } from "../lib/liveClock.ts";
import { paneLifetimes, type UnsentText } from "../lib/paneLifetime.ts";
import { useResolvedLanguage } from "../lib/settingsSelectors.ts";
import { displayPaneTitle } from "./SidebarParts.tsx";
import { Button } from "./ui/Button.tsx";
import { cn } from "./ui/cn.ts";
import { UiDialog, UiDialogBody, UiDialogFooter, UiDialogHeader, UiDialogTitle } from "./ui/Dialog.tsx";
import { UiFrame, UiFramePanel } from "./ui/Frame.tsx";

interface Props {
  machines: readonly Machine[];
  target: { machineId: string; pane: HerdrPane };
  canRecover: boolean;
  onRecover: (text: string, agentOnly: boolean) => boolean;
  onClose: () => void;
}

export function UnsentTextDialog({ machines, target, canRecover, onRecover, onClose }: Props) {
  const t = useT();
  const resolvedLanguage = useResolvedLanguage();
  const closeButton = useRef<HTMLButtonElement>(null);
  const items = useSyncExternalStore(paneLifetimes.subscribe, paneLifetimes.unsent);
  const undoable = useSyncExternalStore(paneLifetimes.subscribe, paneLifetimes.undoable);
  const [copied, setCopied] = useState<string | null>(null);
  const now = useNow(30_000);
  const liveIds = new Set(items.map((item) => item.id));
  const pendingDiscards = undoable.filter((item) => !liveIds.has(item.id));
  const discardedIds = new Set(pendingDiscards.map((item) => item.id));
  const allItems = [...items, ...pendingDiscards].sort((a, b) => b.at - a.at);
  const firstActiveId = items[0]?.id ?? null;

  useEffect(() => { if (items.length === 0 && pendingDiscards.length === 0) onClose(); }, [items.length, pendingDiscards.length, onClose]);

  const pcName = (item: UnsentText): string => machines.find((machine) => machine.id === item.machine_id)?.name ?? item.machine_id;
  const targetMachine = machines.find((machine) => machine.id === target.machineId);
  const targetWorkspace = targetMachine?.snapshot?.workspaces.find((workspace) => workspace.workspace_id === target.pane.workspace_id)?.label ?? target.pane.workspace_id;
  const destination = `${targetMachine?.name ?? target.machineId} · ${targetWorkspace} · ${displayPaneTitle(target.pane)}`;
  const dialogTitle = t("Unsent text · {destination}", { destination });
  const exactWhen = (at: number): string => new Date(at).toLocaleString(resolvedLanguage, { dateStyle: "medium", timeStyle: "short" });
  const relativeWhen = (at: number): string => {
    const diffSec = Math.round((at - now) / 1000);
    const absSec = Math.abs(diffSec);
    try {
      const rtf = new Intl.RelativeTimeFormat(resolvedLanguage, { numeric: "auto" });
      if (absSec < 60) return rtf.format(0, "minute");
      const diffMin = Math.round(diffSec / 60);
      if (Math.abs(diffMin) < 60) return rtf.format(diffMin, "minute");
      const diffHour = Math.round(diffMin / 60);
      if (Math.abs(diffHour) < 48) return rtf.format(diffHour, "hour");
      return rtf.format(Math.round(diffHour / 24), "day");
    } catch {
      return exactWhen(at);
    }
  };

  return (
    <UiDialog
      open
      onClose={onClose}
      initialFocus={closeButton}
      className="unsent-modal w-[min(100%,var(--dialog-w))] max-[640px]:w-full [@media(pointer:coarse),(max-width:640px)]:[&_.btn]:min-h-[var(--touch-target)] [@media(pointer:coarse),(max-width:640px)]:[&_.btn]:h-[var(--touch-target)]"
    >
      <UiDialogHeader>
        <UiDialogTitle id="unsent-title" title={dialogTitle}>{dialogTitle}</UiDialogTitle>
      </UiDialogHeader>
      <UiDialogBody>
        <p className="unsent-lead m-0 mb-3 text-sm text-text-dim">{canRecover ? t("Put in message box adds this text to {destination}. Nothing is sent.", { destination }) : t("Text you had not sent before herdr restarted. Copy it and paste it where you need it. Nothing here is sent.")}</p>
        <UiFrame>
          <UiFramePanel className="overflow-hidden">
            <ul className="unsent-list m-0 flex list-none flex-col p-0 divide-y divide-border-hairline">
              {allItems.map((item) => {
                const isDiscarded = discardedIds.has(item.id);
                const isPrimary = !isDiscarded && item.id === firstActiveId;
                return (
                  <li key={item.id} className={cn("unsent-item flex flex-col gap-2 p-[var(--space-3)]", isDiscarded && "is-discarded")}>
                    <p className="unsent-meta m-0 flex flex-wrap gap-x-2 gap-y-1 text-meta tabular-nums text-text-dim [&>*+*]:before:mr-2 [&>*+*]:before:content-['·']">
                      <span>{pcName(item)}</span>
                      <span>{item.pane_title ?? item.pane_id}</span>
                      <span>{item.kind === "message" ? t("Message box") : item.kind === "line" ? t("Terminal line") : item.kind === "held" ? t("Held input") : t("Held message")}</span>
                      {item.unsure && <span className="unsent-unsure text-notice">{t("May have arrived already")}</span>}
                      <time dateTime={new Date(item.at).toISOString()} title={exactWhen(item.at)}>{relativeWhen(item.at)}</time>
                    </p>
                    <pre className={cn("unsent-text m-0 max-h-[10lh] overflow-auto rounded-md bg-surface-well px-3 py-2 text-sm leading-[var(--lh-base)] whitespace-pre-wrap text-text [overflow-wrap:anywhere]", item.kind === "line" ? "font-mono" : "font-sans", isDiscarded && "opacity-60")} data-kind={item.kind}>{item.text}</pre>
                    <div className="unsent-actions flex flex-wrap gap-2">
                      {canRecover && (
                        <Button variant={isPrimary ? "primary" : "default"} disabled={isDiscarded} title={t("Adds the text to this pane's message box. Nothing is sent.")}
                          onClick={() => { if (onRecover(item.text, item.agent_only === true)) paneLifetimes.discard(item.id, 0); onClose(); }}>{t("Put in message box")}</Button>
                      )}
                      <Button disabled={isDiscarded} onClick={() => {
                        void copyText(item.text).then((done) => { if (done) setCopied(item.id); });
                      }}>{copied === item.id ? t("Copied") : t("Copy")}</Button>
                      {isDiscarded ? (
                        <Button className="unsent-undo min-w-20" onClick={() => { paneLifetimes.restore(item.id); }}>{t("Undo")}</Button>
                      ) : (
                        <Button variant="ghost" className="unsent-discard min-w-20 [&.unsent-discard]:text-text-dim hover-fine:[&.unsent-discard]:hover:enabled:bg-danger-tint hover-fine:[&.unsent-discard]:hover:enabled:text-danger-text" onClick={() => { paneLifetimes.discard(item.id); }}>{t("Discard")}</Button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </UiFramePanel>
        </UiFrame>
      </UiDialogBody>
      <UiDialogFooter><Button ref={closeButton} onClick={onClose}>{t("Close")}</Button></UiDialogFooter>
    </UiDialog>
  );
}
