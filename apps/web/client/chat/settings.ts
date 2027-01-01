import { useSyncExternalStore } from "react";
import { all, fields, pending, said, saved, settingsVersion, subscribeSettings, TOOK, touch } from "../settings.ts";

/** What the old client writes down with whatever else somebody changes, in English: no choice of theirs. */
export const DEFAULT_REPLIES: readonly string[] = ["continue", "yes", "no", "commit and push", "retry"];
const REPLIES = JSON.stringify(DEFAULT_REPLIES);

/** What a person set in either client that only a chat and what is written to an agent go by: it comes with them. */
export const chatSettings = {
  get autoSend() { return all["autoSendQueued"] !== false; },
  get keyRow() { return touch && (saved("ovis:chat-key-row") ?? all["chatKeyRow"]) === true; },
  get collapse(): "off" | "commands" | "updates" {
    const work = saved("ovis:fold-work") ?? all["foldWork"], updates = saved("ovis:fold-updates") ?? all["foldUpdates"];
    return work === false ? "off" : updates === false ? "commands" : "updates";
  },
  get enterSends() { const enter = saved("ovis:enter-sends"); return typeof enter === "boolean" ? enter : all["enterSends"] === false ? false : !touch; },
  get longPaste() { return saved("ovis:composer-attach-long-paste") !== false; },
  /** Over the message box stands nothing until somebody turned it on: the replies for all their devices, what the agent suggests for this one, where there is no Tab key to take it with. */
  get showsReplies() { return all["showQuickReplies"] === true; },
  get suggests() { return touch && all["suggestionChip"] === true; },
  /** Texts one tap sends; null for ours. */
  get quickReplies() {
    const replies = all["quickReplies"];
    return Array.isArray(replies) && JSON.stringify(replies) !== REPLIES ? replies.filter((text): text is string => typeof text === "string" && text.trim() !== "") : null;
  },
  /** What the models thought is shown among their work, and opened at once. */
  get thinking() { return all["showThinking"] === true; },
  get thoughtsOpen() { return saved("ovis:expand-thinking") === true; },
  /** What agents hand to each other is listed there too. */
  get handed() { return saved("ovis:show-delegated-tasks") === true; },
  /** The pages that Claude put on the web are listed at the message box. */
  get artifacts() { return saved("ovis:composer-artifacts") === true; },
  /** What was asked omp beside its conversation is listed there. */
  get sides() { return saved("ovis:composer-btw") === true; },
};

/** What says which buttons stand over the message box. */
const OFFERS = ["suggestionChip", "showQuickReplies", "quickReplies"];
/** They may change in another window of this device, or while no box is there to hear of it. What the PC says goes first. */
function read(): void {
  const kept = fields(saved("ovis:settings"));
  for (const name of OFFERS) if (name in kept && !(name in said.byPc) && !pending.has(name)) all[name] = kept[name];
}
function hear(changed: () => void): () => void {
  const again = (): void => { read(); changed(); }, events = ["storage", "pageshow", TOOK];
  read();
  const stop = subscribeSettings(again);
  for (const event of events) addEventListener(event, again);
  return () => { stop(); for (const event of events) removeEventListener(event, again); };
}
/** Draws anew when chat/composer settings change while the page is open. */
export function useOffers(): void { useSyncExternalStore(hear, () => `${settingsVersion()}|${JSON.stringify(OFFERS.map((name) => all[name]))}`); }
