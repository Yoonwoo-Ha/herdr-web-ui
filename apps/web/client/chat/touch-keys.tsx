import { useState, useSyncExternalStore } from "react";
import { CHAT_KEYS } from "../../../../packages/wire/v1.ts";
import { act, uuid } from "../outbox.ts";
import { pageKeyboard } from "../page-height.ts";
import { use } from "../used.ts";
import { t } from "./words.ts";

const LABELS = { esc: "Esc", tab: "Tab", up: "↑", down: "↓", left: "←", right: "→", enter: "Enter" };
const listen = (change: () => void): (() => void) => {
  const { heard } = pageKeyboard();
  heard.add(change);
  return () => { heard.delete(change); };
};

/** Keys above the phone keyboard go to the agent, without changing the draft or taking its focus. */
export function TouchKeys({ address, pane, agent, run, conversation, connected }: {
  address: string; pane: string; agent: string; run: string | undefined; conversation: string | null | undefined; connected: boolean;
}) {
  const up = useSyncExternalStore(listen, () => pageKeyboard().isUp);
  const [busy, setBusy] = useState(false), [failed, setFailed] = useState(false);
  if (!up) return null;
  const press = async (key: typeof CHAT_KEYS[number]): Promise<void> => {
    setBusy(true); setFailed(false);
    const receipt = await act(`${address}/v1/panes/${encodeURIComponent(pane)}/key`, { request: uuid(), key, agent, run, conversation: conversation ?? undefined }).catch(() => null);
    setBusy(false); setFailed(receipt?.result !== "delivered");
  };
  return <div className="mx-auto w-full max-w-lg flex-none px-safe-2 pb-1">
    {failed && <p className="text-sm text-notice" role="alert">{t.seeTerminal}</p>}
    <div className="flex gap-0.5">{CHAT_KEYS.map((key) => <button type="button" key={key} {...use("composer_chat_key")} disabled={!connected || busy} className="h-11 min-w-0 flex-1 rounded-md bg-raised text-sm font-medium active:bg-accent-soft disabled:opacity-50"
      onMouseDown={(e) => e.preventDefault()} onClick={() => void press(key)}>{LABELS[key]}</button>)}</div>
  </div>;
}
