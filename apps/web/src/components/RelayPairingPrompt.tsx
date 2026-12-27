import { useId, useLayoutEffect, useRef, useState } from "react";
import { Smartphone } from "lucide-react";

import "./DevicePairedNotice.css";
import "./RelayPairingPrompt.css";
import "./RelayPanel.css";
import "./PhonePanel.css";

import type { TailnetNodePrompt } from "../../../../packages/protocol/tailnet-nodes.ts";
import { answerTailnetNode } from "../lib/api.ts";
import { useT } from "../lib/i18n.ts";
import { inFocusTrap } from "../lib/useFocusTrap.ts";
import { failureText } from "../lib/useRelay.ts";

/**
 * A Tailscale device removed on this PC that asks to get back in by the owner's login (apps/host/services/access/tailnet-nodes.ts):
 * its node id in `digits`, shown as it is. Plain Allow or Decline, on this PC's own window: the tailnet authenticated the node and
 * its login, so nothing is compared.
 */
export interface TailnetPrompt {
  /** this ask of it: one that asks anew is a prompt of its own, with a wait of its own */
  readonly id: string;
  readonly label: string;
  readonly digits: string;
  readonly login: string | null;
  readonly asked_at: string;
  readonly own_window: "tailnet";
}

export type PromptPairing = TailnetPrompt;

/** The removed Tailscale device waiting on this PC's own window, as a prompt of this layer. */
export function tailnetPrompts(prompt: TailnetNodePrompt | null): TailnetPrompt[] {
  return prompt === null ? [] : [{ id: `${prompt.id}-${prompt.asked_at}`, label: prompt.hostname, digits: prompt.id, own_window: "tailnet", login: prompt.login, asked_at: prompt.asked_at }];
}

export function secondsLeft(at: number, now: number): number {
  return Math.max(0, Math.ceil((at - now) / 1000));
}

/**
 * The two halves of a sentence that names a node or token in its middle, so each language keeps its own word
 * order. The template is cut at its own `{digits}` before the name goes in: the name is whatever the
 * asking device sent, and must not be able to move the cut or drop what follows it.
 */
export function aroundDigits(template: string, name: string): [string, string] {
  const at = template.indexOf("{digits}");
  const named = (part: string) => part.replaceAll("{name}", () => name);
  return at < 0 ? [`${named(template)} `, ""] : [named(template.slice(0, at)), named(template.slice(at + "{digits}".length))];
}

/**
 * Where the person may be typing: a field (a terminal's is a textarea), or a frame, whose page has the keys
 * while this document only sees the frame focused (the in-app browser's popup, an HTML or PDF preview).
 * Its keys stay its own.
 */
const TEXT_ENTRY = 'input, textarea, select, iframe, embed, object, [contenteditable]:not([contenteditable="false"])';

/**
 * Whether a prompt that arrives may take the focus from `active`. Only where it would be far otherwise:
 * nothing has the focus, or a modal dialog holds Tab inside itself (Settings). Never from a field or a
 * frame, where keys already on their way would land on Allow.
 */
export function takesFocus(active: Element | null): boolean {
  if (active === null || active === document.body) return true;
  if (!(active instanceof HTMLElement) || active.closest(TEXT_ENTRY) !== null) return false;
  return inFocusTrap(active);
}

/**
 * Allowing lets a device into this PC, so it must be meant for the prompt it lands on, by someone who had
 * the time to read it. How long a key cannot press Allow after the prompt arrived, moved to another place
 * in the stack, was handed the focus or had the focus come into it from outside.
 */
export const APPROVE_KEY_GUARD_MS = 1000;
/** The same for a pointer, which is aimed by sight. */
export const APPROVE_POINTER_GUARD_MS = 500;

/** The longest a key or a click is taken to have been on its way to the page. */
export const INPUT_AGE_MAX_MS = 5000;

export function inputAge(timeStamp: unknown, now: number = performance.now()): number {
  if (typeof timeStamp !== "number" || !Number.isFinite(timeStamp) || timeStamp <= 0) return 0;
  return Math.min(INPUT_AGE_MAX_MS, Math.max(0, now - timeStamp));
}

/**
 * Prompts waiting for this PC's own-window approval (removed Tailscale nodes asking back in).
 */
export function RelayPairingPrompt({ pairings, onDecided }: { pairings: readonly PromptPairing[]; readonly onDecided?: () => void }) {
  const t = useT();
  const id = useId();
  const [busy, setBusy] = useState<{ id: string; decision: "approve" | "decline" } | null>(null);
  const [failure, setFailure] = useState<{ id: string; text: string } | null>(null);
  const decide = async (pairing: TailnetPrompt, decision: "approve" | "decline") => {
    setBusy({ id: pairing.id, decision });
    setFailure(null);
    try { await answerTailnetNode(pairing.digits, decision === "approve" ? "allow" : "decline", pairing.asked_at); }
    catch (error) {
      setFailure({ id: pairing.id, text: failureText(error instanceof Error ? error : new Error(String(error))) });
    }
    finally { setBusy(null); onDecided?.(); }
  };

  const ids = pairings.map((pairing) => pairing.id).join(" ");
  const layer = useRef<HTMLDivElement>(null);
  const prompts = useRef(new Map<string, HTMLDivElement>());
  const since = useRef(new Map<string, number>());
  const entered = useRef(new Map<string, number>());
  const pressed = useRef<{ id: string; key: boolean; at: number } | null>(null);
  const places = useRef(new Map<string, number>());
  const held = useRef(false);
  const opener = useRef<HTMLElement | null>(null);
  const replayed = useRef(false);
  useLayoutEffect(() => {
    const arrived = pairings.filter((pairing) => !since.current.has(pairing.id));
    const at = Date.now();
    since.current = new Map(pairings.map((pairing, index) => [pairing.id, places.current.get(pairing.id) === index ? since.current.get(pairing.id) ?? at : at]));
    places.current = new Map(pairings.map((pairing, index) => [pairing.id, index]));
    const active = document.activeElement;
    if (replayed.current) { replayed.current = false; held.current = true; }
    if (layer.current?.contains(active)) return;
    if (!takesFocus(active)) return;
    const next = arrived[0] ?? (held.current ? pairings[0] : undefined);
    const node = next && prompts.current.get(next.id);
    if (!node) return;
    const before = held.current ? opener.current : active instanceof HTMLElement ? active : null;
    node.focus({ preventScroll: true });
    if (document.activeElement !== node) return;
    opener.current = before;
    held.current = true;
    since.current.set(next.id, at);
    const scrolled = layer.current?.scrollTop;
    node.scrollIntoView({ block: "nearest" });
    if (layer.current?.scrollTop !== scrolled) for (const moved of since.current.keys()) since.current.set(moved, at);
  }, [ids]);
  useLayoutEffect(() => {
    const node = layer.current;
    return () => {
      const active = document.activeElement;
      const from = opener.current;
      if (!held.current || !from?.isConnected) return;
      if (active !== null && active !== document.body && !node?.contains(active)) return;
      from.focus({ preventScroll: true });
      replayed.current = true;
    };
  }, []);
  const approve = (pairing: TailnetPrompt, click: { detail: number; timeStamp?: number }): void => {
    const promptId = pairing.id;
    const key = click.detail === 0;
    const press = pressed.current;
    pressed.current = null;
    if (click.detail > 1) return;
    const arrived = since.current.get(promptId);
    if (arrived === undefined) return;
    const from = key ? Math.max(arrived, entered.current.get(promptId) ?? arrived) : arrived;
    const age = Math.max(inputAge(click.timeStamp), press !== null && press.id === promptId && press.key === key ? inputAge(press.at) : 0);
    if (Date.now() - age - from < (key ? APPROVE_KEY_GUARD_MS : APPROVE_POINTER_GUARD_MS)) return;
    void decide(pairing, "approve");
  };

  return (
    <div ref={layer} className="relay-pairing-layer z-[var(--z-palette)]" role="region" aria-live="assertive" aria-label={t("Devices waiting for approval")}
      onFocus={(event) => {
        const from = event.relatedTarget;
        if (!held.current && from instanceof HTMLElement && !event.currentTarget.contains(from) && inFocusTrap(from)) opener.current = from;
        held.current = true;
        for (const [entering, node] of prompts.current) {
          if (event.target instanceof Node && node.contains(event.target) && !(from instanceof Node && node.contains(from))) entered.current.set(entering, Date.now());
        }
      }}
      onBlur={(event) => { if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) held.current = false; }}>
      {pairings.map((pairing) => {
        const deciding = busy?.id === pairing.id ? busy.decision : null;
        const digits = (
          <strong className="relay-pairing-digits inline-block px-1 bg-input rounded-sm font-mono text-md font-semibold tabular-nums tracking-[var(--tracking-code)] whitespace-nowrap text-text-strong">
            {pairing.digits}
          </strong>
        );
        const [before, after] = aroundDigits(t("{name} was removed on this PC and asks to get back in over Tailscale. Node {digits}"), pairing.label);
        const metaClass =
          "relay-pairing-left text-text-dim text-meta tabular-nums whitespace-nowrap [[data-own-window='listed']_&]:block [[data-own-window='listed']_&]:whitespace-normal [[data-own-window='listed']_&]:[overflow-wrap:anywhere]";
        return (
          <div key={pairing.id} ref={(node) => { if (node) prompts.current.set(pairing.id, node); else prompts.current.delete(pairing.id); }}
            className="update-notice is-paired relay-pairing-prompt w-[min(100%,calc(var(--sidebar-w)*2))] pointer-events-auto bg-panel border border-border rounded-md [&>svg]:flex-none [&>svg]:w-[var(--icon-size)] [&>svg]:h-[var(--icon-size)] [&>svg]:text-accent"
            role="group" aria-labelledby={`${id}-${pairing.id}`} tabIndex={-1}
            data-testid="relay-pairing-prompt" data-own-window={pairing.own_window}>
            <Smartphone aria-hidden="true" />
            <span>
              <span id={`${id}-${pairing.id}`}>{before}{digits}{after}</span>
              {pairing.login !== null && <span className={metaClass} data-testid="relay-pairing-login"> · {pairing.login}</span>}
              {failure?.id === pairing.id && <span className="relay-error text-danger-text" role="alert"> {failure.text}</span>}
            </span>
            <div className="device-paired-actions flex flex-none items-center gap-2 ms-auto">
              <button type="button" className="btn btn-primary" disabled={deciding !== null} aria-busy={deciding === "approve" ? true : undefined}
                onKeyDown={(event) => { if ((event.key === "Enter" || event.key === " ") && !event.repeat) pressed.current = { id: pairing.id, key: true, at: event.timeStamp }; }}
                onPointerDown={(event) => { pressed.current = { id: pairing.id, key: false, at: event.timeStamp }; }}
                onClick={(event) => approve(pairing, event)}>{t("Allow")}</button>
              <button type="button" className="btn" disabled={deciding !== null} aria-busy={deciding === "decline" ? true : undefined} onClick={() => void decide(pairing, "decline")}>{t("Decline")}</button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
