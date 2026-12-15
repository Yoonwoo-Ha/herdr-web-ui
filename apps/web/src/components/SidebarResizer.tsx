import { useEffect, useState } from "react";
import { useT } from "../lib/i18n.ts";
import { sidebar } from "../lib/panelWidth.ts";
import { usePanelResize, type ResizerProps } from "../lib/usePanelResize.ts";
import { cn } from "./ui/cn.ts";

/** An overlay scrollbar takes no width and is not found. */
function onListScrollbar(sidebar: Element | null | undefined, x: number, y: number): boolean {
  if (!sidebar) return false;
  return document.elementsFromPoint(x, y).some((element) => {
    if (!(element instanceof HTMLElement) || element === sidebar || !sidebar.contains(element) || element.scrollHeight <= element.clientHeight) return false;
    const border = parseFloat(getComputedStyle(element).borderRightWidth) || 0;
    const bar = element.offsetWidth - element.clientWidth - element.clientLeft - border;
    const right = element.getBoundingClientRect().right - border;
    return bar > 0 && x >= right - bar && x < right;
  });
}

export function SidebarResizer(props: ResizerProps) {
  const t = useT();
  const { dragging, handle } = usePanelResize(sidebar, props);
  const { ref } = handle;
  const [yielding, setYielding] = useState(false);
  useEffect(() => {
    let mouse: { x: number; y: number } | null = null;
    let buttons = 0;
    const check = (): void => {
      const grip = ref.current;
      if (!grip || mouse === null || buttons !== 0) return;
      const box = grip.getBoundingClientRect();
      const over = mouse.x >= box.left && mouse.x < box.right && mouse.y >= box.top && mouse.y < box.bottom;
      setYielding(over && onListScrollbar(grip.parentElement, mouse.x, mouse.y));
    };
    const onPointer = (event: globalThis.PointerEvent): void => {
      if (event.pointerType !== "mouse") { mouse = null; setYielding(false); return; }
      mouse = { x: event.clientX, y: event.clientY };
      buttons = event.buttons;
      check();
    };
    window.addEventListener("pointermove", onPointer, { passive: true });
    window.addEventListener("pointerdown", onPointer, { capture: true, passive: true });
    window.addEventListener("pointerup", onPointer, { capture: true, passive: true });
    window.addEventListener("scroll", check, { capture: true, passive: true });
    window.addEventListener("wheel", check, { passive: true });
    window.addEventListener("resize", check);
    const sidebar = ref.current?.parentElement;
    const observer = sidebar && typeof ResizeObserver !== "undefined" ? new ResizeObserver(check) : null;
    if (sidebar) observer?.observe(sidebar);
    return () => {
      window.removeEventListener("pointermove", onPointer);
      window.removeEventListener("pointerdown", onPointer, { capture: true });
      window.removeEventListener("pointerup", onPointer, { capture: true });
      window.removeEventListener("scroll", check, { capture: true });
      window.removeEventListener("wheel", check);
      window.removeEventListener("resize", check);
      observer?.disconnect();
    };
  }, [ref]);

  return (
    <div
      {...handle}
      className={cn(
        'sidebar-resizer absolute top-0 right-[calc(var(--space-2)*-1)] bottom-0 z-[var(--z-banner)] hidden min-[769px]:block w-[var(--pointer-target)] cursor-col-resize touch-none after:content-[""] after:absolute after:top-0 after:bottom-0 after:left-[calc(100%-var(--space-2)-var(--hairline))] after:w-[calc(var(--hairline)*2)] after:bg-transparent after:transition-[background-color] after:duration-[var(--dur-fast)] after:ease-out motion-reduce:after:transition-none focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--ring-inset-offset)] focus-visible:after:bg-accent',
        dragging ? "is-dragging after:bg-accent hover:after:bg-accent" : "hover:after:bg-border-strong",
        yielding && "is-yielding pointer-events-none",
      )}
      aria-label={t("Resize sidebar")}
      title={t("Drag to resize · double-click to reset")}
    />
  );
}
