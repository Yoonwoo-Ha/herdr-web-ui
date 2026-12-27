/**
 * A long press on a rendered Markdown link in the Android app and the iOS Home Screen app opens the
 * phone's link sheet, since those WebViews draw no usable link menu of their own.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { ExternalLink, Link2, Share2 } from "lucide-react";

import { RowMenu, type RowMenuItem } from "./RowMenu.tsx";
import { LONG_PRESS_CLICK_MS, LONG_PRESS_MS, LONG_PRESS_SLOP } from "./TabStrip.tsx";
import { copyText } from "../../../../next/bridge/lib/clipboard.ts";
import { useT } from "../lib/i18n.ts";
import { inAndroidApp } from "../../../../next/bridge/lib/nativeApp.ts";
import { inIosHomeScreenApp } from "../../../../next/bridge/lib/safariLinks.ts";
import { useSettingsSelector } from "../lib/settingsSelectors.ts";
import { openExternal } from "../../../../next/bridge/lib/externalLink.ts";

export function pressedLink(event: MouseEvent): HTMLAnchorElement | null {
  // Android ends a dragged text selection with a contextmenu typed "mouse": that is the selection's, not the link's
  if ((event as Partial<PointerEvent>).pointerType === "mouse") return null;
  return event.target instanceof Element ? event.target.closest<HTMLAnchorElement>(".markdown a[href]") : null;
}

/** The address's host, or "" for one no URL parser takes (an older WebView has no URL.canParse). */
function hostOf(href: string): string {
  try {
    return new URL(href).host;
  } catch {
    return "";
  }
}

export function MarkdownLinkMenu() {
  const t = useT();
  const reuseExternalLinkTab = useSettingsSelector((settings) => settings.reuseExternalLinkTab);
  const [pressed, setPressed] = useState<{ link: HTMLAnchorElement; point: { x: number; y: number } } | null>(null);
  const close = useCallback(() => setPressed(null), []);
  // the iOS long press whose lift may still click its link; Open link clears it, so its own click is not dropped
  const opened = useRef<{ link: HTMLAnchorElement; until: number } | null>(null);
  useEffect(() => {
    if (!inAndroidApp()) return;
    const onContextMenu = (event: MouseEvent): void => {
      const link = pressedLink(event);
      if (link === null) return;
      // the WebView would select the link's words instead, which copies them and not the address
      event.preventDefault();
      setPressed({ link, point: { x: event.clientX, y: event.clientY } });
    };
    document.addEventListener("contextmenu", onContextMenu);
    return () => document.removeEventListener("contextmenu", onContextMenu);
  }, []);
  useEffect(() => {
    if (!inIosHomeScreenApp()) return;
    // iOS fires no contextmenu for a touch: https://bugs.webkit.org/show_bug.cgi?id=213953
    const root = document.documentElement;
    root.toggleAttribute("data-ios-link-menu", true);
    let held: { x: number; y: number; timer: number } | null = null;
    // the link under a touch is not selectable while the touch lasts, so a selection over a sentence keeps its words
    let touched: HTMLAnchorElement | null = null;
    const cancel = (): void => {
      if (held !== null) window.clearTimeout(held.timer);
      held = null;
    };
    const lift = (): void => {
      cancel();
      touched?.removeAttribute("data-held");
      touched = null;
      if (opened.current !== null && opened.current.until === Infinity) opened.current.until = performance.now() + LONG_PRESS_CLICK_MS;
    };
    const onDown = (event: PointerEvent): void => {
      lift();
      // the lift's click always comes before the next touch, so a click after this one is the user's
      opened.current = null;
      if (!event.isPrimary) return;

      const link = pressedLink(event);
      if (link === null) return;

      touched = link;
      link.toggleAttribute("data-held", true);
      const point = { x: event.clientX, y: event.clientY };
      held = { ...point, timer: window.setTimeout(() => {
        held = null;
        opened.current = { link, until: Infinity };
        setPressed({ link, point });
      }, LONG_PRESS_MS) };
    };
    const onMove = (event: PointerEvent): void => {
      if (held !== null && Math.hypot(event.clientX - held.x, event.clientY - held.y) > LONG_PRESS_SLOP) cancel();
    };
    // the lift may still click the link, which would open it under its own sheet; a later click is the user's
    const onClick = (event: MouseEvent): void => {
      const lifted = opened.current;
      if (lifted === null || performance.now() > lifted.until || !(event.target instanceof Node) || !lifted.link.contains(event.target)) return;
      opened.current = null;
      event.preventDefault();
      event.stopPropagation();
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("pointermove", onMove);
    document.addEventListener("pointerup", lift);
    document.addEventListener("pointercancel", lift);
    document.addEventListener("click", onClick, true);
    return () => {
      lift();
      root.removeAttribute("data-ios-link-menu");
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerup", lift);
      document.removeEventListener("pointercancel", lift);
      document.removeEventListener("click", onClick, true);
    };
  }, []);
  if (pressed === null) return null;
  const { link, point } = pressed;
  const href = link.href;
  const text = link.textContent?.trim() ?? "";
  // Markdown links any address it reads, one no URL parser takes (port 99999) included
  const title = text !== "" && text !== href ? text : hostOf(href) || href;
  const items: RowMenuItem[] = [
    { id: "copy", label: t("Copy link"), icon: Link2, run: () => { void copyText(href); } },
    { id: "open", label: t("Open link"), icon: ExternalLink, run: () => {
      opened.current = null;
      if (link.isConnected) link.click();
      else openExternal(href, "link", reuseExternalLinkTab);
    } },
    ...(typeof navigator.share === "function" ? [{ id: "share", label: t("Share link"), icon: Share2, run: () => {
      // the share sheet rejects when the user closes it: nothing to tell them
      navigator.share({ url: href }).catch(() => undefined);
    } }] : []),
  ];
  return <RowMenu anchor={link} point={point} restoreFocusTo={null} title={title} detail={title === href ? undefined : href} items={items} onClose={close} />;
}
