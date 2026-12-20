import { useLayoutEffect, type RefObject } from "react";

import { requestShownFrame } from "./shownFrame.ts";

function makeSentinel(doc: Document, edge: "start" | "end", axis: "block" | "inline", inlineGap: number): HTMLSpanElement {
  const el = doc.createElement("span");
  el.setAttribute("aria-hidden", "true");
  el.setAttribute("data-edge-sentinel", edge);
  el.style.display = "block";
  el.style.flex = "none";
  el.style.width = "1px";
  el.style.height = "1px";
  el.style.pointerEvents = "none";
  if (axis === "inline") {
    const pull = `-${inlineGap + 1}px`;
    if (edge === "start") el.style.marginInlineEnd = pull;
    else el.style.marginInlineStart = pull;
  } else if (edge === "start") {
    el.style.marginBottom = "-1px";
  } else {
    el.style.marginTop = "-1px";
  }
  return el;
}

/** Marks the edges content lies past: `data-fade-top`/`-bottom` for a list, `data-fade-start`/`-end` for a row that scrolls sideways. */
export function useEdgeFades(ref: RefObject<HTMLElement | null>, axis: "block" | "inline" = "block"): void {
  useLayoutEffect(() => {
    const list = ref.current;
    if (list === null || typeof list.toggleAttribute !== "function") return;
    const startAttr = axis === "inline" ? "data-fade-start" : "data-fade-top";
    const endAttr = axis === "inline" ? "data-fade-end" : "data-fade-bottom";

    if (typeof IntersectionObserver === "function" && typeof list.prepend === "function" && typeof list.append === "function") {
      const doc = list.ownerDocument;
      const inlineGap = axis === "inline" && typeof getComputedStyle === "function"
        ? Number.parseFloat(getComputedStyle(list).columnGap) || 0
        : 0;
      const start = makeSentinel(doc, "start", axis, inlineGap);
      const end = makeSentinel(doc, "end", axis, inlineGap);
      list.prepend(start);
      list.append(end);
      const io = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            const bounds = entry.rootBounds;
            const visible = bounds === null ? true : axis === "inline" ? bounds.width > 0 : bounds.height > 0;
            const past = visible && !entry.isIntersecting;
            if (entry.target === start) list.toggleAttribute(startAttr, past);
            else if (entry.target === end) list.toggleAttribute(endAttr, past);
          }
        },
        { root: list, threshold: 0 },
      );
      io.observe(start);
      io.observe(end);
      // Direct childList only: keep sentinels pinned at both edges as React adds or removes rows.
      const keepEdges = typeof MutationObserver === "undefined"
        ? null
        : new MutationObserver(() => {
            if (list.firstChild !== start) list.prepend(start);
            if (list.lastChild !== end) list.append(end);
          });
      keepEdges?.observe(list, { childList: true });
      return () => {
        io.disconnect();
        keepEdges?.disconnect();
        start.remove();
        end.remove();
      };
    }

    if (typeof list.addEventListener !== "function") return;
    let cancel: (() => void) | null = null;
    const read = (): void => {
      cancel = null;
      // a pixel of slack: a fractional scroll position never quite reaches the end
      if (axis === "inline") {
        list.toggleAttribute(startAttr, list.scrollLeft > 1);
        list.toggleAttribute(endAttr, list.scrollLeft + list.clientWidth < list.scrollWidth - 1);
        return;
      }
      list.toggleAttribute(startAttr, list.scrollTop > 1);
      list.toggleAttribute(endAttr, list.scrollTop + list.clientHeight < list.scrollHeight - 1);
    };
    const schedule = (): void => { cancel ??= requestShownFrame(read); };
    read();
    list.addEventListener("scroll", schedule, { passive: true });
    const resized = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    resized?.observe(list);
    const changed = typeof MutationObserver === "undefined" ? null : new MutationObserver(schedule);
    changed?.observe(list, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden", "class"] });
    return () => {
      list.removeEventListener("scroll", schedule);
      resized?.disconnect();
      changed?.disconnect();
      cancel?.();
    };
  }, [ref, axis]);
}
