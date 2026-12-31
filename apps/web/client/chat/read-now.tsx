import { type ReactNode, useState } from "react";
import { use } from "../used.ts";
import { language } from "../words.ts";
import type { Acts } from "./entries.tsx";
import { LOST, undone } from "./undone.ts";

const LABEL = { en: "Read now", ja: "今すぐ読ませる", zh: "让它立即读取", ko: "지금 읽히기" }[language];

/** Has the agent read what waits for it, where it `can`, while what it runs goes on in the background. What comes of it the chat shows. */
export function ReadNow({ can, act, terminal }: { can: boolean; act: NonNullable<Acts["now"]>; terminal: ReactNode }) {
  const [busy, setBusy] = useState(false), [trouble, setTrouble] = useState<string | null>(null);
  // it was told of a button that was there
  if (trouble && !can) setTrouble(null);
  const press = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setTrouble(null);
    const receipt = await act().catch(() => LOST);
    // where it reads them by itself, soon, or has done so, that is no trouble
    if (receipt?.result !== "delivered") setTrouble(undone(receipt));
    setBusy(false);
  };
  return <>
    {(can || busy) && <>&nbsp;·<button type="button" {...use("chat_read_now")} className="min-h-8.5 px-2 font-medium text-accent aria-disabled:opacity-50 touch:min-h-11" aria-disabled={busy} onClick={() => void press()}>{LABEL}</button></>}
    {trouble && <p className="w-full text-right text-blocked" role="alert">{trouble} <span className="[&>a]:inline-flex [&>a]:min-h-8.5 [&>a]:items-center [&>a]:px-2 [&>a]:font-medium touch:[&>a]:min-h-11">{terminal}</span></p>}
  </>;
}
