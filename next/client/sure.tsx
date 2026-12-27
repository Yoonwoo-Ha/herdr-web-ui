import { Drawer } from "@base-ui/react/drawer";
import { useRef, useState } from "react";
import { BTN, BTN_DANGER } from "./buttons.ts";
import { drawn } from "./go.ts";
import { Window } from "./window.tsx";
import { t } from "./words.ts";

/** Asks before something ends that nobody brings back. Without `yes` it only says what cannot be done here. `said`: what came of it when it was asked before. `busy`: it is being done, and no longer to be stopped. */
export function Sure({ title, text, said = null, yes, busy = false, act, onClose }: { title: string; text: string; said?: string | null; yes?: string | undefined; busy?: boolean; act?: () => void; onClose: () => void }) {
  const sure = useRef(false), no = useRef<HTMLButtonElement>(null), [{ opener, over }] = useState(() => ({ opener: document.activeElement, over: drawn() }));
  /** Whatever opened it may have ended with what it asked about: then the keyboard is for what is shown next. */
  const back = (): HTMLElement | boolean => !sure.current || opener instanceof HTMLElement && opener !== document.body && opener.isConnected && drawn() === over && opener;
  return (
    <Window title={title} asks={no} busy={busy} finalFocus={back} onClose={() => { sure.current = false; onClose(); }} foot={<>
      <Drawer.Close ref={no} className={BTN} disabled={busy}>{yes === undefined ? t.close : t.cancel}</Drawer.Close>
      {yes !== undefined && <button type="button" className={BTN_DANGER} disabled={busy} onClick={() => { sure.current = true; act?.(); }}>{yes}</button>}
    </>}>
      <div className="min-h-0 overflow-y-auto overscroll-contain px-5 pt-1 pb-5">
        <Drawer.Description className="wrap-anywhere">{text}</Drawer.Description>
        {said && <p className="mt-2 text-blocked wrap-anywhere" role="alert">{said}</p>}
      </div>
    </Window>
  );
}
