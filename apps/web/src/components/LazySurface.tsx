import { Suspense, useEffect, useRef, type ReactNode } from "react";
import { useT } from "../lib/i18n.ts";
import { clearFilesFolder } from "../lib/paletteFolders.ts";
import { usePhoneSheetBack } from "../lib/sheetHistory.ts";
import { RenderBoundary } from "./RenderBoundary.tsx";
import { UiDialog } from "./ui/Dialog.tsx";

/** `pane`: a tab of a pane's document panel (components/DocPanel.tsx), which fills the tab and is no layer over the app. */
export type LazySurfaceMode = "docked" | "modal" | "page" | "sheet" | "pane";

/** Escape closes the surface while its chunk loads or after it failed, as the surface itself would once drawn. */
function useEscapeClose(onClose: (() => void) | undefined): void {
  useEffect(() => {
    if (!onClose) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      // an IME's Escape cancels its candidate; WebKit can send it after compositionend, as key code 229
      if (event.key !== "Escape" || event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);
}

const NOOP = (): void => {};

/** A modal fallback owns the keyboard as the dialog it stands for will: Tab stays inside until that dialog mounts. */
function ModalFallback({ mode, label, onClose, children }: { mode: "modal" | "sheet"; label: string; onClose?: (() => void) | undefined; children: ReactNode }) {
  const surface = useRef<HTMLDivElement>(null);
  return (
    <UiDialog
      open
      onClose={onClose ?? NOOP}
      manageBack={mode === "sheet"}
      disablePointerDismissal={!onClose}
      aria-label={label}
      surfaceRef={surface}
      initialFocus={() => surface.current?.querySelector<HTMLElement>("button:not(:disabled)") ?? surface.current}
      tabIndex={-1}
    >
      {children}
    </UiDialog>
  );
}

interface FallbackProps {
  mode: LazySurfaceMode;
  label?: string;
  hidden?: boolean;
  onClose?: () => void;
}

function LazyLoadError({ mode, label, hidden, onClose }: FallbackProps) {
  const t = useT();
  // a hidden surface keeps its failure for when it is shown again
  useEscapeClose(hidden || mode === "pane" ? undefined : onClose);
  if (hidden) return null;

  const message = t("Ovis could not load. Check your connection, then try again.");
  const card = (
    <div className="error-state m-[var(--space-2)] p-[var(--space-3)] border [border-width:var(--hairline)] border-status-blocked rounded-md bg-danger-tint" role="alert">
      <p className="error-message m-0 mb-[var(--space-3)] text-sm text-danger-text [overflow-wrap:anywhere]">{message}</p>
      <div className="app-crash-actions flex flex-wrap gap-[var(--space-2)]">
        <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>{t("Reload app")}</button>
        {onClose && <button type="button" className="btn" onClick={onClose}>{t("Close")}</button>}
      </div>
    </div>
  );

  if (mode === "docked") return <aside className="file-panel relative flex flex-col w-[var(--file-panel-shown-w,min(42vw,var(--dialog-w)))] flex-[0_0_var(--file-panel-shown-w,min(42vw,var(--dialog-w)))] min-w-0 min-h-0 border-l border-border bg-surface-canvas @container/file-panel">{card}</aside>;
  if (mode === "page") return <main className="file-reader h-full flex flex-col min-w-0">{card}</main>;
  if (mode === "pane") return <div className="doc-panel-fallback flex-auto min-w-0 min-h-0 overflow-auto">{card}</div>;
  return <ModalFallback mode={mode} label={label ?? message} onClose={onClose}>{card}</ModalFallback>;
}

function LazyLoading({ mode, label, hidden, onClose }: FallbackProps) {
  const t = useT();
  // a dialog asked for and dismissed before its chunk came stays closed: the key is not lost to the wait
  useEscapeClose((mode === "modal" || mode === "sheet") && !hidden ? onClose : undefined);
  if (hidden) return null;
  const noteClass = "file-viewer-note mt-[var(--space-3)] mx-0 mb-0 text-text-dim text-sm pointer-coarse:text-dense-row text-center";
  if (mode === "docked") {
    return (
      <aside className="file-panel relative flex flex-col w-[var(--file-panel-shown-w,min(42vw,var(--dialog-w)))] flex-[0_0_var(--file-panel-shown-w,min(42vw,var(--dialog-w)))] min-w-0 min-h-0 border-l border-border bg-surface-canvas @container/file-panel" role="status" aria-busy="true">
        <p className={`${noteClass} px-[var(--space-3)]`}>{t("Opening…")}</p>
      </aside>
    );
  }
  if (mode === "page") {
    return (
      <main className="file-reader h-full flex flex-col min-w-0">
        <p className={noteClass} role="status">{t("Opening…")}</p>
      </main>
    );
  }
  if (mode === "pane") {
    return (
      <div className="doc-panel-fallback flex-auto min-w-0 min-h-0" role="status" aria-busy="true">
        <p className={`${noteClass} px-[var(--space-3)]`}>{t("Opening…")}</p>
      </div>
    );
  }
  return (
    <ModalFallback mode={mode} label={label ?? t("Opening…")} onClose={onClose}>
      <p className={noteClass} role="status">{t("Opening…")}</p>
    </ModalFallback>
  );
}

/**
 * Local error boundary + Suspense boundary for optional lazy-loaded surfaces so a failed chunk
 * download offers Close/Reload without crashing sibling panes, and docked/page surfaces hold
 * accessible loading state and layout geometry while the chunk arrives.
 */
export function LazySurface({ resetKey = null, children, ...fallback }: FallbackProps & {
  resetKey?: unknown;
  children?: ReactNode;
}) {
  return (
    <RenderBoundary resetKey={resetKey} fallback={() => <LazyLoadError {...fallback} />}>
      <Suspense fallback={<LazyLoading {...fallback} />}>
        {children}
      </Suspense>
    </RenderBoundary>
  );
}

/**
 * Eager shell for lazy FilesDialog: claims phone Back history synchronously in the opening commit
 * (preventing a closing sheet's popstate from dismissing Files before its chunk mounts) and clears
 * any unconsumed "Open in Files" path when closed before mount.
 */
export function LazyFilesHost({ docked, covered, viewing, onClose, resetKey, children }: {
  docked: boolean;
  covered: boolean;
  viewing: boolean;
  onClose: () => void;
  resetKey?: unknown;
  children?: ReactNode;
}) {
  usePhoneSheetBack(onClose, !viewing && !docked, false, true);
  // StrictMode's dev replay runs this cleanup and the setup again at once: only a host still gone a task later closed
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      queueMicrotask(() => { if (!mounted.current) clearFilesFolder(); });
    };
  }, []);
  return (
    <LazySurface mode={docked ? "docked" : "modal"} hidden={docked && covered} onClose={onClose} resetKey={resetKey}>
      {children}
    </LazySurface>
  );
}
