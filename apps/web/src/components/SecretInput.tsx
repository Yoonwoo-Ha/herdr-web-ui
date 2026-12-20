import { useEffect, useRef, useState } from "react";
import { LockKeyhole, Send } from "lucide-react";
import { validSecret } from "../../../../packages/protocol/secret-prompt.ts";
import { useT } from "../lib/i18n.ts";
import type { SubmitResult } from "../lib/ws.ts";
import { Button } from "./ui/Button.tsx";
import { Input } from "./ui/Field.tsx";

/**
 * A DOM-only value: no drafts, queue, React state or retry copy of the secret. `unchecked`: the PC types what is
 * sent without reading its screen first (a PC not yet updated, at a prompt it does not know: HerdrSocket.typesSecret),
 * which the field says.
 */
export function SecretInput({ prompt, active = true, unchecked = false, onSend, onCancel }: {
  prompt: string;
  active?: boolean;
  unchecked?: boolean;
  onSend: (value: string) => Promise<SubmitResult> | null;
  onCancel: () => void;
}) {
  const t = useT();
  const input = useRef<HTMLInputElement>(null);
  const alive = useRef(true);
  const busy = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    alive.current = true;
    const clear = () => { if (input.current) input.current.value = ""; };
    const hidden = () => { if (document.hidden) clear(); };
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("pagehide", clear);
    return () => { alive.current = false; clear(); document.removeEventListener("visibilitychange", hidden); window.removeEventListener("pagehide", clear); };
  }, []);
  useEffect(() => { if (!active && input.current) input.current.value = ""; }, [active]);
  return <form className="secret-input m-3 p-3 border border-border-hairline-active rounded-lg bg-surface-overlay shadow-menu shrink-0 [.terminal-stack:not(.is-chat)>.terminal-input-slot>&]:absolute [.terminal-stack:not(.is-chat)>.terminal-input-slot>&]:right-0 [.terminal-stack:not(.is-chat)>.terminal-input-slot>&]:bottom-0 [.terminal-stack:not(.is-chat)>.terminal-input-slot>&]:left-0 [.terminal-stack:not(.is-chat)>.terminal-input-slot>&]:z-[var(--z-banner)] [.terminal-stack:not(.is-chat)>.terminal-input-slot>&]:max-h-[calc(var(--terminal-input-room)-2*var(--space-3))] [.terminal-stack:not(.is-chat)>.terminal-input-slot>&]:overflow-y-auto [.terminal-stack.is-peek>.terminal-input-slot>&]:absolute [.terminal-stack.is-peek>.terminal-input-slot>&]:right-0 [.terminal-stack.is-peek>.terminal-input-slot>&]:bottom-0 [.terminal-stack.is-peek>.terminal-input-slot>&]:left-0 [.terminal-stack.is-peek>.terminal-input-slot>&]:z-[var(--z-banner)] [.terminal-stack.is-peek>.terminal-input-slot>&]:max-h-[calc(var(--terminal-input-room)-2*var(--space-3))] [.terminal-stack.is-peek>.terminal-input-slot>&]:overflow-y-auto" onSubmit={(event) => {
    event.preventDefault();
    if (busy.current || !input.current) return;
    let value = input.current.value;
    input.current.value = "";
    if (!validSecret(value, prompt)) { setError(t("Enter a single-line password or PIN.")); return; }
    busy.current = true; setPending(true); setError(null);
    const result = onSend(value);
    value = "";
    void Promise.resolve(result).then((result) => {
      if (!alive.current) return;
      if (!result?.ok) setError(result?.code === "unsupported" ? t("Update this PC to use masked input.") : t("Check the terminal before entering the secret again."));
    }, () => { if (alive.current) setError(t("Check the terminal before entering the secret again.")); }).finally(() => {
      busy.current = false;
      if (alive.current) setPending(false);
    });
  }}>
    <label className="secret-input-label flex flex-wrap items-center gap-2 text-sm [overflow-wrap:anywhere]"><LockKeyhole size={16} aria-hidden="true" /> {prompt}
      <Input ref={input} className="basis-full min-w-0" type="password" aria-label={t("Password or PIN")} autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} maxLength={4096} disabled={pending}
        onKeyDown={(event) => { if (event.key === "Enter" && (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)) event.preventDefault(); }} />
    </label>
    <p className="secret-input-note text-text-dim text-meta my-2">{t("Sent directly to this terminal. Never saved as a draft or queued.")}</p>
    {unchecked && <p className="secret-input-note text-text-dim text-meta my-2">{t("This PC is not updated: what you type goes to the terminal without checking that the prompt is still there.")}</p>}
    <div className="secret-input-actions flex gap-2">
      <Button type="submit" variant="primary" className="pointer-coarse:[&.btn]:min-h-[var(--touch-target)]" disabled={pending}><Send size={14} aria-hidden="true" /> {t("Send")}</Button>
      <Button className="pointer-coarse:[&.btn]:min-h-[var(--touch-target)]" disabled={pending} onClick={() => { if (input.current) input.current.value = ""; onCancel(); }}>{t("Cancel")}</Button>
    </div>
    {error && <p className="secret-input-error text-danger-text text-sm mt-2" role="status">{error}</p>}
  </form>;
}
