import { useState } from "react";
import { Copy, RefreshCw } from "lucide-react";

import "./CompactPair.css";

import { copyText } from "../../../../next/bridge/lib/clipboard.ts";
import { useT } from "../lib/i18n.ts";
import { QrCode } from "./QrCode.tsx";

const QR_SIZE = 132;

export function CompactPair({ qr, qrLabel, code, shown = code, codeLabel, busy = false, qrNote, onRefresh }: {
  qr: string | null; qrLabel: string; code: string | null; shown?: string | null; codeLabel: string; busy?: boolean; qrNote?: string | undefined; onRefresh: () => void;
}) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const copy = () => {
    if (code === null) return;
    void copyText(code).then((ok) => {
      if (!ok) return;
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    });
  };
  return (
    <div className="compact-pair flex items-center gap-4 min-w-0 [&>.qr]:flex-none [&>.qr]:w-[var(--qr-size)] [&>.qr]:h-[var(--qr-size)] [&>.qr]:rounded-sm">
      {qr !== null ? <QrCode value={qr} label={qrLabel} size={QR_SIZE} />
        // a code with no address to put in a QR code stands alone: no empty box beside it
        : qrNote !== undefined || busy || code === null ? <div className="compact-pair-qr-empty flex-none grid place-items-center w-[var(--qr-size)] h-[var(--qr-size)] p-2 rounded-sm border border-dashed border-border-strong bg-elevated text-text-dim text-xs leading-[var(--lh-base)] text-center" role="status">{qrNote ?? (busy ? t("Getting a code…") : "")}</div> : null}
      <div className="compact-pair-side flex flex-col gap-3 min-w-0">
        <p className="compact-pair-code m-0 font-mono text-pairing font-semibold tracking-[var(--tracking-code)] [overflow-wrap:anywhere]" aria-label={codeLabel} aria-live="polite">{shown ?? "…"}</p>
        <div className="compact-pair-actions flex flex-wrap gap-2">
          <button type="button" className="btn" disabled={busy} aria-busy={busy || undefined} onClick={onRefresh}><RefreshCw aria-hidden="true" />{t("Refresh")}</button>
          <button type="button" className="btn" disabled={code === null} onClick={copy}><Copy aria-hidden="true" />{copied ? t("Copied") : t("Copy")}</button>
        </div>
      </div>
    </div>
  );
}
