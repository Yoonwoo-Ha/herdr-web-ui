import { useEffect, useRef, useState, type Ref } from "react";
import { copyText } from "../../../../next/bridge/lib/clipboard.ts";
import { crashProbe, type CrashRegion } from "../lib/crashProbe.ts";
import { readDeviceTimingReport } from "../lib/deviceTimings.ts";
import { resolveLanguage, t, translate, useT, type Language } from "../lib/i18n.ts";
import { loadSettings } from "../lib/settings.ts";
import { Button } from "./ui/Button.tsx";

const CRASH_MAIN = "app-crash box-border flex items-center justify-center min-h-[var(--app-height,100dvh)] p-[var(--space-4)] bg-bg text-text";
const CRASH_CARD = "app-crash-card error-state w-full max-w-[520px] m-0 p-[var(--space-3)] border [border-width:var(--hairline)] border-status-blocked rounded-md bg-danger-tint";
const ERROR_MSG = "error-message m-0 mb-[var(--space-3)] text-sm text-danger-text [overflow-wrap:anywhere]";

export function crashDetails(error: unknown): string {
  const head = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  const stack = error instanceof Error && error.stack ? error.stack : "";
  const trace = stack.startsWith(head) ? stack.slice(head.length).replace(/^\n/, "") : stack;
  const timings = readDeviceTimingReport().text;
  return [head, trace, `Path: ${window.location.pathname}`, `User agent: ${navigator.userAgent}`, timings].filter((line) => line !== "").join("\n");
}

/**
 * What the page shows when a render error reached the top of the tree (main.tsx). It sits
 * outside SettingsProvider, which may be what threw, so it reads the module-level `t` (the
 * language last set, English before any) and never a context. An installed web app has no
 * browser reload button, so Reload app is the way back.
 */
export function AppCrash({ error }: { error: unknown }) {
  const details = crashDetails(error);
  const detailsRef = useRef<HTMLPreElement>(null);
  const [copied, setCopied] = useState<boolean | null>(null);
  return (
    <main className={CRASH_MAIN}>
      <div className={CRASH_CARD} role="alert">
        <h1 className="app-crash-title m-0 mb-[var(--space-2)] text-lg font-semibold text-danger-text">{t("Something went wrong")}</h1>
        <p className={ERROR_MSG}>{t("The app hit an error and stopped drawing. Your terminals keep running in herdr.")}</p>
        <div className="app-crash-actions flex flex-wrap gap-[var(--space-2)]">
          <Button variant="primary" className="[@media(pointer:coarse)]:min-h-[var(--touch-target)]" onClick={() => window.location.reload()}>{t("Reload app")}</Button>
          <Button className="[@media(pointer:coarse)]:min-h-[var(--touch-target)]" onClick={() => void copyText(details, detailsRef.current).then(setCopied)}>{copied === true ? t("Copied") : t("Copy details")}</Button>
        </div>
        <details className="app-crash-details mt-[var(--space-3)] text-xs text-text-dim" open={copied === false || undefined}>
          <summary>{t("Details")}</summary>
          <pre ref={detailsRef} className="max-h-[40dvh] mt-[var(--space-2)] mb-0 overflow-auto font-mono whitespace-pre-wrap [overflow-wrap:anywhere] select-text">{details}</pre>
        </details>
      </div>
    </main>
  );
}

/**
 * What the hosted shell shows when its code still did not load after one reload (lib/relay/boot.ts):
 * nothing broke in the app, so no crash details, only the way to try again. It shows before any
 * SettingsProvider set the language, so it reads the saved one itself.
 */
export function AppLoadFailed({ retry }: { retry: () => void }) {
  let language: Language;
  try { language = resolveLanguage(loadSettings().language); } catch { language = resolveLanguage("system"); }
  const t = (key: string): string => translate(language, key);
  return (
    <main className={CRASH_MAIN}>
      <div className={CRASH_CARD} role="alert">
        <p className={ERROR_MSG}>{t("Ovis could not load. Check your connection, then try again.")}</p>
        <div className="app-crash-actions flex flex-wrap gap-[var(--space-2)]">
          <Button variant="primary" className="[@media(pointer:coarse)]:min-h-[var(--touch-target)]" onClick={retry}>{t("Try again")}</Button>
        </div>
      </div>
    </main>
  );
}

export function RegionCrash({ message, retry, retryLabel, buttonRef, onShown }: {
  message: string; retry: () => void; retryLabel?: string; buttonRef?: Ref<HTMLButtonElement>; onShown?: (() => void) | undefined;
}) {
  const t = useT();
  useEffect(() => { onShown?.(); }, [onShown]);
  return (
    <div className="error-state m-[var(--space-2)] p-[var(--space-3)] border [border-width:var(--hairline)] border-status-blocked rounded-md bg-danger-tint" role="alert">
      <p className={ERROR_MSG}>{message}</p>
      <Button ref={buttonRef} className="[@media(pointer:coarse)]:min-h-[var(--touch-target)]" onClick={retry}>{retryLabel ?? t("Try again")}</Button>
    </div>
  );
}

export function CrashProbe({ region }: { region: CrashRegion }) {
  crashProbe(region);
  return null;
}
