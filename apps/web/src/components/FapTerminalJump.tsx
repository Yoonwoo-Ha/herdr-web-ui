import { useEffect, useRef, useState } from "react";
import { FAP_TERMINAL_PATH, FAP_WHOLE_THREAD, type FapTerminalQuery, type FapTerminalResult, type FapTerminalTarget } from "../../../../packages/protocol/fap-terminal.ts";
import { createWebOvisTransport } from "../lib/api-request-id.ts";
import type { UseFapThreadOptions } from "../lib/fap/useFapThread.ts";
import { useT } from "../lib/i18n.ts";

export type ShowFapTerminal = (paneId: string, terminalId: string, lifetime: string) => boolean | void;

interface Props extends FapTerminalQuery, Pick<UseFapThreadOptions, "transport" | "client"> {
  readonly show: ShowFapTerminal;
  readonly className: string;
  readonly turn: string | undefined;
}

/** The first lookup offers navigation. A click rechecks the exact terminal, including its per-run label. */
export function FapTerminalJump({ thread, bootId, hostId, turn, client, transport, className, show }: Props) {
  const t = useT();
  const latest = useRef(show);
  latest.current = show;
  const [offer, setOffer] = useState<{ kind: "show" | "retry"; follow(): Promise<void> } | null>(null);
  const [checking, setChecking] = useState(false);
  const [changed, setChanged] = useState(false);
  useEffect(() => {
    setOffer(null);
    setChecking(false);
    setChanged(false);
    if (!bootId || !hostId || !FAP_WHOLE_THREAD.test(thread)) return;
    const controller = new AbortController();
    const { signal } = controller;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const page = client?.transport ?? createWebOvisTransport(transport);
    const read = async (): Promise<FapTerminalResult | null> => {
      try {
        const response = await page.fetch(FAP_TERMINAL_PATH, {
          method: "POST", headers: { "content-type": "application/json" }, signal,
          body: JSON.stringify({ thread, bootId, hostId } satisfies FapTerminalQuery),
        });
        if (!response.ok) return null;
        const result = await response.json() as FapTerminalResult;
        const target = result.terminal;
        if (target === null) return result;
        return [target.paneId, target.terminalId, target.lifetime, target.instanceId].every(value => typeof value === "string" && value)
          ? result : null;
      } catch { return null; }
    };
    let busy = false;
    const follow = async (expected: FapTerminalTarget) => {
      if (signal.aborted || busy) return;
      busy = true;
      setChecking(true);
      const now = (await read())?.terminal;
      if (signal.aborted) return;
      busy = false;
      setChecking(false);
      if (now && now.instanceId === expected.instanceId && now.terminalId === expected.terminalId
        && now.lifetime === expected.lifetime && now.paneId === expected.paneId
        && latest.current(now.paneId, now.terminalId, now.lifetime) !== false) return;
      setChanged(true);
      setOffer(null);
    };
    // One manual lookup per click. Even a temporary failure can look like an absent
    // terminal. Keep the retry until a fresh target is available for a separate click.
    const checkAgain = async () => {
      if (signal.aborted || busy) return;
      busy = true;
      setChecking(true);
      const target = (await read())?.terminal;
      if (signal.aborted) return;
      busy = false;
      setChecking(false);
      setChanged(!target);
      if (target) setOffer({ kind: "show", follow: () => follow(target) });
    };
    const inspect = async (remaining: number) => {
      const result = await read();
      if (!result || signal.aborted) return;
      const target = result.terminal;
      if (target) setOffer({ kind: "show", follow: () => follow(target) });
      else if (result.starting !== true) setOffer(null);
      else if (remaining) retry = setTimeout(() => void inspect(remaining - 1), 2_000);
      else setOffer({ kind: "retry", follow: checkAgain });
    };
    void inspect(3);
    return () => { controller.abort(); clearTimeout(retry); };
  }, [thread, bootId, hostId, turn, client, transport]);
  return <>
    {changed && <span role="status">{t("Worker terminal unavailable")}</span>}
    {offer && (
      <button type="button" className={className} disabled={checking} onClick={() => void offer.follow()}>
        {checking ? t("Checking terminal…") : offer.kind === "retry" ? `${t("Terminal")} · ${t("Check again")}` : t("Show worker terminal")}
      </button>
    )}
  </>;
}
