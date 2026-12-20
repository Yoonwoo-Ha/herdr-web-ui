/**
 * ChatView holds the viewer, not the chat row, so a row scrolled out of the render window does not
 * close it.
 */
import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { Check, ChevronLeft, ChevronRight, Copy, Download, ImageOff, Minus, Plus, Scan, X } from "lucide-react";

import { canCopyImage, copyImage } from "../lib/clipboard.ts";
import { useT } from "../lib/i18n.ts";
import { actualSizeFactor, arrowAction, wrapIndex, zoomPercent, type GalleryImage } from "../lib/imageViewer.ts";
import { imageFile, saveInApp, saveRoute, shareFile } from "../lib/saveImage.ts";
import { nativeModalOver } from "../lib/useFocusTrap.ts";
import { useResourceUrl } from "../lib/useResourceUrl.ts";
import { usesRelay } from "../lib/transport.ts";
import { FIT, MAX_ZOOM, MIN_ZOOM, PAN_STEP, STEP, zoomAt, type View } from "./MermaidLightbox.tsx";
import { cn } from "./ui/cn.ts";
import { UiDialog } from "./ui/Dialog.tsx";

const CLICK_DRAG_PX = 4;

function LightboxThumb({ image, active, label, onSelect }: {
  readonly image: GalleryImage;
  readonly active: boolean;
  readonly label: string;
  readonly onSelect: () => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  // A thumbnail is the whole picture, read again over a relay: a long gallery's are read only as
  // they come into the strip's view, and the strip clips the rest out of every intersection.
  const [seen, setSeen] = useState(() => typeof IntersectionObserver === "undefined");
  useEffect(() => {
    const node = ref.current;
    if (seen || node === null) return;
    const observer = new IntersectionObserver((entries) => { if (entries.some((entry) => entry.isIntersecting)) setSeen(true); });
    observer.observe(node);
    return () => observer.disconnect();
  }, [seen]);
  const src = useResourceUrl(seen ? image.src : null);
  useEffect(() => {
    if (active) ref.current?.scrollIntoView?.({ inline: "nearest", block: "nearest" });
  }, [active]);
  return (
    <button
      ref={ref}
      type="button"
      className={cn(
        "image-lightbox-thumb flex-none w-[var(--lightbox-thumb)] h-[var(--lightbox-thumb)] p-[var(--space-half)] border [border-width:var(--hairline)] rounded-sm bg-panel cursor-pointer touch-manipulation transition-[border-color,box-shadow,background-color] duration-[var(--dur-fast)] ease-out motion-reduce:transition-none focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--ring-offset)]",
        active ? "is-active border-accent ring-2 ring-accent" : "border-border-hairline hover-fine:hover:border-border-hairline-active hover-fine:hover:bg-hover",
      )}
      aria-label={label}
      aria-current={active ? "true" : undefined}
      title={image.name}
      onClick={onSelect}
    >
      <img className="block w-full h-full rounded-xs object-cover" src={src ?? undefined} alt="" draggable={false} />
    </button>
  );
}

export function ImageLightbox({ images, index, onClose, filmstrip = true }: {
  readonly images: GalleryImage[];
  readonly index: number;
  readonly onClose: () => void;
  readonly filmstrip?: boolean;
}) {
  const t = useT();
  const close = useRef<HTMLButtonElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [stageNode, setStageNode] = useState<HTMLDivElement | null>(null);
  const setStage = useCallback((node: HTMLDivElement | null) => {
    stage.current = node;
    setStageNode(node);
  }, []);
  const picture = useRef<HTMLImageElement>(null);
  const [current, setCurrent] = useState(() => wrapIndex(index, images.length));
  const [view, setView] = useState<View>(FIT);
  const latest = useRef(view);
  latest.current = view;
  const [fit, setFit] = useState(1);
  const [failed, setFailed] = useState<string | null>(null);
  const [copied, setCopied] = useState<"done" | "failed" | null>(null);
  const [dragging, setDragging] = useState(false);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{ primary: boolean; downOnImage: boolean; moved: boolean; multi: boolean; x: number; y: number } | null>(null);
  const count = images.length;
  const activeIndex = Math.min(current, Math.max(0, count - 1));
  const image = images[activeIndex];
  const src = useResourceUrl(image?.src ?? null);
  // where a download link would replace the app (the iOS app, a home-screen app), Download hands
  // the shown picture to the share sheet instead: its own bytes keep their image type, which a
  // relay download (application/octet-stream) would lose, and Save Image needs. The Android app
  // saves those same bytes to Downloads
  const [route] = useState(saveRoute);
  const viaShare = route !== "link";
  const download = useResourceUrl(viaShare ? null : image?.src.startsWith("/api/") && usesRelay(image.src)
    ? `${image.src}${image.src.includes("?") ? "&" : "?"}download=1` : image?.src ?? null);
  const many = count > 1;
  const showStrip = filmstrip && many;
  const copyable = canCopyImage();
  // the sheet opens only within the tap, so the file is read once the picture has loaded, and
  // Download waits for it
  const [prepared, setPrepared] = useState<{ src: string; file: File | null } | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);
  const [saved, setSaved] = useState(false);
  const preparing = useRef<AbortController | null>(null);
  // a tap while a save runs is dropped, so taps never hold several copies of the picture
  const busy = useRef(false);
  const shown = useRef(image?.src);
  shown.current = image?.src;
  useEffect(() => () => preparing.current?.abort(), []);
  const prepare = (): void => {
    if (!viaShare || image === undefined) return;
    preparing.current?.abort();
    const abort = new AbortController();
    preparing.current = abort;
    const at = image.src;
    imageFile(at, image.file, picture.current, abort.signal).then(
      (file) => setPrepared({ src: at, file }),
      () => { if (!abort.signal.aborted) setPrepared({ src: at, file: null }); },
    );
  };
  const ready = prepared !== null && prepared.src === image?.src ? prepared : null;
  const save = (): void => {
    if (ready === null || busy.current) return;
    if (ready.file === null) {
      setSaveFailed(true);
      prepare();
      return;
    }
    busy.current = true;
    void (route === "app" ? saveInApp(ready.file) : shareFile(ready.file)).then((result) => {
      busy.current = false;
      if (shown.current !== ready.src) return;
      setSaveFailed(result === "failed");
      setSaved(result === "saved");
    });
  };

  const measure = (): void => {
    const node = picture.current;
    if (node && node.naturalWidth > 0 && node.offsetWidth > 0) setFit(node.offsetWidth / node.naturalWidth);
  };
  useEffect(() => {
    const node = stageNode;
    if (!node || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [stageNode]);

  const center = (): { x: number; y: number } => {
    const box = stage.current?.getBoundingClientRect();
    return { x: (box?.width ?? 0) / 2, y: (box?.height ?? 0) / 2 };
  };
  const zoomBy = (factor: number): void => { const c = center(); setView((v) => zoomAt(v, factor, c.x, c.y)); };
  const goTo = (next: number): void => {
    if (next === activeIndex) return;
    setCurrent(next);
    setView(FIT);
    setFit(1);
    setCopied(null);
    setSaveFailed(false);
    setSaved(false);
    preparing.current?.abort();
  };
  const step = (by: -1 | 1): void => goTo(wrapIndex(activeIndex + by, count));

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const node = surface.current;
      if (!node || nativeModalOver(node)) return;
      // a dialog opened over this one by its shortcut (Settings) has the keys; the focus may
      // also rest on the body (Safari after a click on the stage), which is still ours
      const dialog = event.target instanceof Element ? event.target.closest('[aria-modal="true"]') : null;
      if (dialog !== null && dialog !== node) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      switch (event.key) {
        case "+": case "=": zoomBy(STEP); break;
        case "-": case "_": zoomBy(1 / STEP); break;
        case "0": setView(FIT); break;
        default: {
          const action = arrowAction(event.key, latest.current.scale > 1, count, PAN_STEP);
          if (action === null) return;
          if (action.kind === "pan") setView((v) => ({ ...v, x: v.x + action.dx, y: v.y + action.dy }));
          else step(action.by);
        }
      }
      event.stopPropagation();
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [count, activeIndex]);

  // React's onWheel is passive and could not stop the page behind from scrolling
  useEffect(() => {
    const node = stageNode;
    if (!node) return;
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault();
      const box = node.getBoundingClientRect();
      // a trackpad pinch (ctrl) sends small deltas; a mouse wheel notch is a fixed step
      const factor = Math.exp(-event.deltaY * (event.ctrlKey ? 0.01 : 0.0015));
      setView((v) => zoomAt(v, factor, event.clientX - box.left, event.clientY - box.top));
    };
    node.addEventListener("wheel", onWheel, { passive: false });
    return () => node.removeEventListener("wheel", onWheel);
  }, [stageNode]);

  const isOnImage = (target: EventTarget | null): boolean =>
    picture.current !== null && target instanceof Node && (target === picture.current || picture.current.contains(target));

  const down = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    if (pointers.current.size === 0) {
      gesture.current = {
        primary: event.button === 0,
        downOnImage: isOnImage(event.target),
        moved: false,
        multi: false,
        x: event.clientX,
        y: event.clientY,
      };
    } else if (gesture.current !== null) {
      gesture.current.multi = true;
    }
    try { event.currentTarget.setPointerCapture?.(event.pointerId); } catch {}
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    setDragging(true);
  };
  const move = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const held = pointers.current;
    const before = held.get(event.pointerId);
    if (!before) return;
    const after = { x: event.clientX, y: event.clientY };
    if (gesture.current !== null && !gesture.current.moved
      && Math.hypot(after.x - gesture.current.x, after.y - gesture.current.y) > CLICK_DRAG_PX) {
      gesture.current.moved = true;
    }
    const box = event.currentTarget.getBoundingClientRect();
    if (held.size === 2) {
      const other = [...held.entries()].find(([id]) => id !== event.pointerId)![1];
      const was = Math.hypot(before.x - other.x, before.y - other.y);
      const now = Math.hypot(after.x - other.x, after.y - other.y);
      const mid = { x: (after.x + other.x) / 2 - box.left, y: (after.y + other.y) / 2 - box.top };
      const shift = { x: (after.x - before.x) / 2, y: (after.y - before.y) / 2 };
      if (was > 0) setView((v) => { const z = zoomAt(v, now / was, mid.x, mid.y); return { ...z, x: z.x + shift.x, y: z.y + shift.y }; });
    } else {
      setView((v) => ({ ...v, x: v.x + after.x - before.x, y: v.y + after.y - before.y }));
    }
    held.set(event.pointerId, after);
  };
  const up = (event: ReactPointerEvent<HTMLDivElement>): void => {
    pointers.current.delete(event.pointerId);
    if (pointers.current.size === 0) setDragging(false);
  };
  const cancel = (event: ReactPointerEvent<HTMLDivElement>): void => {
    pointers.current.delete(event.pointerId);
    if (pointers.current.size === 0) {
      setDragging(false);
      gesture.current = null;
    }
  };
  const onStageClick = (event: ReactMouseEvent<HTMLDivElement>): void => {
    const currentGesture = gesture.current;
    gesture.current = null;
    if (currentGesture !== null) {
      if (!currentGesture.primary || currentGesture.downOnImage || currentGesture.moved || currentGesture.multi) return;
      onClose();
      return;
    }
    if (isOnImage(event.target)) return;
    onClose();
  };
  const toggle = (event: ReactMouseEvent<HTMLDivElement>): void => {
    const box = event.currentTarget.getBoundingClientRect();
    setView((v) => v.scale === 1 && v.x === 0 && v.y === 0 ? zoomAt(v, actualSizeFactor(fit), event.clientX - box.left, event.clientY - box.top) : FIT);
  };

  const copy = async (): Promise<void> => {
    const node = picture.current;
    if (!node) return;
    const ok = await copyImage(node);
    setCopied(ok ? "done" : "failed");
    if (ok) window.setTimeout(() => setCopied((state) => state === "done" ? null : state), 1500);
  };

  if (image === undefined) return null;
  const unavailable = failed === image.src;
  return (
    <UiDialog
      open
      onClose={onClose}
      initialFocus={close}
      surfaceRef={surface}
      disablePointerDismissal
      aria-label={t("Image viewer")}
      scrimClassName="image-lightbox-scrim [&.image-lightbox-scrim]:p-0 [&.image-lightbox-scrim]:bg-[color-mix(in_srgb,var(--bg)_82%,transparent)] backdrop-blur-[8px] [@media(prefers-contrast:more)]:[&.image-lightbox-scrim]:bg-bg [@media(prefers-contrast:more)]:backdrop-blur-none [@media(display-mode:window-controls-overlay)]:[-webkit-app-region:no-drag] [@media(display-mode:window-controls-overlay)]:[app-region:no-drag] [html[data-mac-title-bar]_&]:[-webkit-app-region:no-drag] [html[data-mac-title-bar]_&]:[app-region:no-drag]"
      className={cn(
        "image-lightbox [--lightbox-thumb:var(--touch-target)] relative w-full h-full overflow-hidden [&.image-lightbox]:max-h-none [&.image-lightbox]:rounded-none [&.image-lightbox]:border-0 [&.image-lightbox]:bg-transparent [&.image-lightbox]:shadow-none [&.image-lightbox]:pb-0",
        showStrip && "has-strip",
      )}
    >
      <div className="image-lightbox-bar absolute top-[calc(var(--space-3)+env(safe-area-inset-top,0px))] right-[calc(var(--space-3)+env(safe-area-inset-right,0px))] z-[1] flex items-center gap-[var(--space-1)] p-[var(--space-1)] bg-[var(--card-glass)] [-webkit-backdrop-filter:var(--glass-blur)] [backdrop-filter:var(--glass-blur)] border [border-width:var(--hairline)] border-border-hairline-active bg-clip-padding rounded-lg shadow-menu [@media(display-mode:window-controls-overlay)]:top-[calc(var(--space-3)+env(titlebar-area-y,0px)+env(titlebar-area-height,0px))] [html[data-mac-title-bar]_&]:top-[calc(var(--space-3)+var(--mac-title-bar-h,0px))]">
        <button type="button" className="icon-button" onClick={() => zoomBy(1 / STEP)} disabled={view.scale <= MIN_ZOOM} aria-label={t("Zoom out")} title={t("Zoom out")}><Minus aria-hidden="true" /></button>
        <span className="image-lightbox-zoom min-w-[4ch] text-center text-text-dim font-mono text-xs tabular-nums" aria-live="off">{zoomPercent(view.scale, fit)}%</span>
        <button type="button" className="icon-button" onClick={() => zoomBy(STEP)} disabled={view.scale >= MAX_ZOOM} aria-label={t("Zoom in")} title={t("Zoom in")}><Plus aria-hidden="true" /></button>
        <button type="button" className="icon-button" onClick={() => setView(FIT)} aria-label={t("Fit to screen")} title={t("Fit to screen")}><Scan aria-hidden="true" /></button>
        {copyable && <button type="button" className={cn("icon-button", copied === "done" && "is-copied text-status-done")} onClick={() => void copy()} disabled={unavailable} aria-label={copied === "done" ? t("Copied") : t("Copy image")} title={copied === "done" ? t("Copied") : t("Copy image")}>
          {copied === "done" ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
        </button>}
        {viaShare
          ? <button type="button" className="icon-button" onClick={save} disabled={unavailable || ready === null} aria-label={t("Download")} title={t("Download")}><Download aria-hidden="true" /></button>
          : <a className="icon-button" href={download ?? undefined} download={image.file} aria-label={t("Download")} title={t("Download")}><Download aria-hidden="true" /></a>}
        <button ref={close} type="button" className="icon-button" onClick={onClose} aria-label={t("Close")} title={t("Close")}><X aria-hidden="true" /></button>
      </div>
      <div
        ref={setStage}
        className={cn(
          "image-lightbox-stage absolute top-0 inset-x-0 overflow-hidden touch-none select-none",
          showStrip ? "bottom-[calc(var(--lightbox-thumb)+2*var(--space-2)+env(safe-area-inset-bottom,0px))]" : "bottom-0",
          dragging ? "is-dragging cursor-grabbing" : "cursor-default",
        )}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={cancel}
        onClick={onStageClick}
        onDoubleClick={toggle}
      >
        <div className="image-lightbox-canvas absolute inset-0 flex items-center justify-center origin-top-left" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}>
          {!unavailable && <img
            ref={picture}
            key={image.src}
            className={cn(
              "block w-auto h-auto max-w-[calc(100%-2*var(--space-4))] max-h-[calc(100%-2*(var(--control-h)+2*var(--space-3)))] [@media(display-mode:window-controls-overlay)]:max-h-[calc(100%-2*(var(--control-h)+2*var(--space-3)+env(titlebar-area-y,0px)+env(titlebar-area-height,0px)))] [html[data-mac-title-bar]_&]:max-h-[calc(100%-2*(var(--control-h)+2*var(--space-3)+var(--mac-title-bar-h,0px)))]",
              dragging ? "cursor-grabbing" : "cursor-grab",
            )}
            src={src ?? undefined}
            alt={image.name}
            draggable={false}
            onLoad={() => { measure(); prepare(); }}
            onError={() => setFailed(image.src)}
          />}
        </div>
        {unavailable && <p className="image-lightbox-failed absolute inset-0 flex flex-col items-center justify-center gap-[var(--space-2)] m-0 text-text-dim text-sm [&_svg]:w-[var(--space-6)] [&_svg]:h-[var(--space-6)]" role="alert"><ImageOff aria-hidden="true" /><span>{t("Image unavailable")}</span></p>}
      </div>
      <div className="image-lightbox-foot absolute bottom-[calc(var(--space-3)+env(safe-area-inset-bottom,0px))] left-[calc(var(--space-3)+env(safe-area-inset-left,0px))] right-[calc(var(--space-3)+env(safe-area-inset-right,0px))] z-[1] w-fit max-w-[calc(100%-2*var(--space-3)-env(safe-area-inset-left,0px)-env(safe-area-inset-right,0px))] mx-auto flex flex-col items-center gap-[var(--space-1)] p-[var(--space-1)] bg-[var(--card-glass)] [-webkit-backdrop-filter:var(--glass-blur)] [backdrop-filter:var(--glass-blur)] border [border-width:var(--hairline)] border-border-hairline-active bg-clip-padding rounded-lg shadow-menu">
        <div className="image-lightbox-foot-row flex items-center gap-[var(--space-1)] min-w-0 max-w-full">
          {many && <button type="button" className="icon-button" onClick={() => step(-1)} aria-label={t("Previous image")} title={t("Previous image")}><ChevronLeft aria-hidden="true" /></button>}
          <p className="image-lightbox-caption flex items-baseline gap-[var(--space-2)] min-w-0 m-0 px-[var(--space-2)] text-text text-sm" aria-live="polite">
            <span className="image-lightbox-name min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{image.name}</span>
            {many && <span className="image-lightbox-count flex-none text-text-dim text-xs tabular-nums">{t("{n} of {count}", { n: activeIndex + 1, count })}</span>}
          </p>
          {many && <button type="button" className="icon-button" onClick={() => step(1)} aria-label={t("Next image")} title={t("Next image")}><ChevronRight aria-hidden="true" /></button>}
        </div>
        {showStrip && (
          <div className="image-lightbox-strip flex gap-[var(--space-2)] max-w-full p-[var(--space-1)] overflow-x-auto" role="group" aria-label={t("Attached files")}>
            {images.map((item, idx) => (
              <LightboxThumb key={item.src} image={item} active={idx === activeIndex}
                label={`${item.name} (${t("{n} of {count}", { n: idx + 1, count })})`}
                onSelect={() => goTo(idx)} />
            ))}
          </div>
        )}
        {copied === "failed" && <p className="image-lightbox-note m-0 px-[var(--space-2)] pb-[var(--space-1)] text-status-blocked text-xs text-center" role="alert">{t("Couldn't copy the image. Download it instead.")}</p>}
        {saveFailed && <p className="image-lightbox-note m-0 px-[var(--space-2)] pb-[var(--space-1)] text-status-blocked text-xs text-center" role="alert">{t("Couldn't save the image.")}</p>}
        {saved && <p className="image-lightbox-note is-done m-0 px-[var(--space-2)] pb-[var(--space-1)] text-status-done text-xs text-center" role="status">{t("Saved to Downloads.")}</p>}
      </div>
    </UiDialog>
  );
}
