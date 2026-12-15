import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { act, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";

import { ApiError } from "@ovis/sdk/host";
import { openPage, type Page } from "../../lib/page.fixture.ts";
import { SettingsProvider } from "../../lib/settings.ts";
import * as sheetHistory from "../../lib/sheetHistory.ts";
import { ConfirmDialog } from "../ConfirmDialog.tsx";
import {
  UiDialog,
  UiDialogBody,
  UiDialogClose,
  UiDialogFooter,
  UiDialogHeader,
  UiDialogTitle,
} from "./Dialog.tsx";

describe("UiDialog", () => {
  let page: Page;

  beforeEach(() => {
    page = openPage("http://localhost:7317/");
    Object.defineProperty(page.window, "matchMedia", {
      configurable: true,
      writable: true,
      value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    });
  });

  afterEach(async () => {
    await page.close();
  });

  const dispatchEscape = async (
    target: EventTarget = document.activeElement ?? document.body,
    extra: Partial<{ isComposing: boolean; keyCode: number }> = {},
  ): Promise<KeyboardEvent> => {
    const event = new window.KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    if (extra.isComposing !== undefined) {
      Object.defineProperty(event, "isComposing", { value: extra.isComposing });
    }
    if (extra.keyCode !== undefined) {
      Object.defineProperty(event, "keyCode", { value: extra.keyCode });
    }
    await act(async () => {
      target.dispatchEvent(event);
    });
    return event;
  };

  it("renders markers, supports zIndex class/style and render={<form />}, and never locks body scroll", async () => {
    let submitted = 0;
    await page.render(
      <UiDialog
        open
        onClose={() => {}}
        role="alertdialog"
        zIndex="calc(var(--z-modal) + 4)"
        className="custom-box"
        scrimClassName="custom-scrim"
        render={<form onSubmit={(e) => { e.preventDefault(); submitted += 1; }} />}
      >
        <UiDialogHeader><UiDialogTitle>Save</UiDialogTitle></UiDialogHeader>
        <UiDialogBody>Body</UiDialogBody>
        <UiDialogFooter>
          <UiDialogClose className="btn">Cancel</UiDialogClose>
          <button type="submit" className="btn btn-primary">Submit</button>
        </UiDialogFooter>
      </UiDialog>,
    );

    const scrim = document.querySelector<HTMLElement>(".modal-scrim.custom-scrim")!;
    const popup = document.querySelector<HTMLFormElement>("form.modal.custom-box")!;
    expect(scrim).not.toBeNull();
    expect(scrim.style.zIndex).toBe("calc(var(--z-modal) + 4)");
    expect(scrim.classList.contains("z-[var(--z-modal)]")).toBe(false);
    expect(popup.getAttribute("role")).toBe("alertdialog");
    expect(popup.getAttribute("aria-modal")).toBe("true");
    expect(document.body.style.overflow).toBe("");
    await act(async () => { popup.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
    expect(submitted).toBe(1);

    // Tailwind zIndex class omits default z-[var(--z-modal)] so elevated dialogs stay above parents
    await page.render(
      <UiDialog open onClose={() => {}} zIndex="z-[calc(var(--z-modal)+4)]">
        <UiDialogBody>Elevated</UiDialogBody>
      </UiDialog>,
    );
    const elevatedScrim = document.querySelector<HTMLElement>(".modal-scrim")!;
    expect(elevatedScrim.classList.contains("z-[calc(var(--z-modal)+4)]")).toBe(true);
    expect(elevatedScrim.classList.contains("z-[var(--z-modal)]")).toBe(false);

    // Omitting zIndex applies the default z-[var(--z-modal)] class
    await page.render(
      <UiDialog open onClose={() => {}}>
        <UiDialogBody>Default z</UiDialogBody>
      </UiDialog>,
    );
    expect(document.querySelector<HTMLElement>(".modal-scrim")!.classList.contains("z-[var(--z-modal)]")).toBe(true);
  });

  it("closes on Escape and stops propagation, but guards busy, paused, IME, focusInOtherModal and nativeModalOver", async () => {
    let closes = 0;
    let windowEscapes = 0;
    const onWindowEscape = (e: KeyboardEvent) => { if (e.key === "Escape") windowEscapes += 1; };
    window.addEventListener("keydown", onWindowEscape);

    try {
      await page.render(
        <UiDialog open onClose={() => { closes += 1; }} busy>
          <UiDialogBody><button type="button">Inside</button></UiDialogBody>
        </UiDialog>,
      );
      await dispatchEscape();
      expect(closes).toBe(0);

      await page.render(
        <UiDialog open onClose={() => { closes += 1; }} paused>
          <UiDialogBody><button type="button">Inside</button></UiDialogBody>
        </UiDialog>,
      );
      await dispatchEscape();
      expect(closes).toBe(0);

      await page.render(
        <UiDialog open onClose={() => { closes += 1; }}>
          <UiDialogBody><input type="text" /></UiDialogBody>
        </UiDialog>,
      );
      const input = document.querySelector<HTMLInputElement>("input")!;
      await act(async () => { input.focus(); });
      await dispatchEscape(input, { isComposing: true });
      await dispatchEscape(input, { keyCode: 229 });
      expect(closes).toBe(0);

      // focus inside another aria-modal surface: Escape propagates to window so the covering dialog closes
      const other = document.body.appendChild(document.createElement("div"));
      other.setAttribute("aria-modal", "true");
      const otherBtn = other.appendChild(document.createElement("button"));
      await act(async () => { otherBtn.focus(); });
      windowEscapes = 0;
      await dispatchEscape(otherBtn);
      expect(closes).toBe(0);
      expect(windowEscapes).toBe(1);
      expect(document.querySelector("#root")?.getAttribute("aria-hidden")).not.toBe("true");
      other.remove();

      // native <dialog> matching :modal
      const nativeDialog = document.body.appendChild(document.createElement("dialog"));
      const origMatches = nativeDialog.matches.bind(nativeDialog);
      Object.defineProperty(nativeDialog, "matches", {
        configurable: true,
        value: (sel: string) => sel === ":modal" || origMatches(sel),
      });
      await act(async () => { input.focus(); });
      await dispatchEscape(input);
      expect(closes).toBe(0);
      nativeDialog.remove();

      // already-handled Escape (defaultPrevented by an earlier covering dialog's listener)
      const prevented = new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
      prevented.preventDefault();
      await act(async () => { input.dispatchEvent(prevented); });
      expect(closes).toBe(0);

      // normal Escape closes and stops propagation
      windowEscapes = 0;
      await dispatchEscape(input);
      expect(closes).toBe(1);
      expect(windowEscapes).toBe(0);
    } finally {
      window.removeEventListener("keydown", onWindowEscape);
    }
  });

  it("ignores Escape already prevented by an earlier covering dialog that unpauses UiDialog on the same key", async () => {
    let innerCloses = 0;
    let outerCloses = 0;
    function Stacked() {
      const [outerOpen, setOuterOpen] = useState(true);
      return (
        <>
          <UiDialog open={outerOpen} onClose={() => { outerCloses += 1; flushSync(() => setOuterOpen(false)); }}>
            <UiDialogBody><button type="button" data-id="outer">Outer</button></UiDialogBody>
          </UiDialog>
          <UiDialog open paused={outerOpen} onClose={() => { innerCloses += 1; }}>
            <UiDialogBody><button type="button" data-id="inner">Inner</button></UiDialogBody>
          </UiDialog>
        </>
      );
    }
    await page.render(<Stacked />);
    await dispatchEscape(document.body);
    expect(outerCloses).toBe(1);
    expect(innerCloses).toBe(0);

    await dispatchEscape(document.body);
    expect(innerCloses).toBe(1);
  });

  it("cycles Tab across an external .relay-pairing-prompt without skipping its container", async () => {
    const rect = [new page.window.DOMRect(0, 0, 100, 30)] as unknown as DOMRectList;
    Object.defineProperty(page.window.HTMLElement.prototype, "getClientRects", {
      configurable: true,
      value: () => rect,
    });

    const prompt = document.body.appendChild(document.createElement("div"));
    prompt.className = "relay-pairing-prompt";
    prompt.tabIndex = -1;
    prompt.scrollIntoView = () => {};
    const approve = prompt.appendChild(document.createElement("button"));
    approve.textContent = "Approve";
    approve.scrollIntoView = () => {};
    const deny = prompt.appendChild(document.createElement("button"));
    deny.textContent = "Deny";
    deny.scrollIntoView = () => {};

    await page.render(
      <UiDialog open onClose={() => {}}>
        <UiDialogBody>
          <button type="button" data-id="first">First</button>
          <button type="button" data-id="second">Second</button>
        </UiDialogBody>
      </UiDialog>,
    );

    const first = document.querySelector<HTMLButtonElement>('[data-id="first"]')!;
    const second = document.querySelector<HTMLButtonElement>('[data-id="second"]')!;
    const tab = async (shiftKey = false) => {
      await act(async () => {
        (document.activeElement ?? document.body).dispatchEvent(
          new window.KeyboardEvent("keydown", { key: "Tab", shiftKey, bubbles: true, cancelable: true }),
        );
      });
    };

    await act(async () => { second.focus(); });
    await tab(false);
    expect(document.activeElement === prompt).toBe(true);
    await tab(false);
    expect(document.activeElement === approve).toBe(true);
    await tab(false);
    expect(document.activeElement === deny).toBe(true);
    await tab(false);
    expect(document.activeElement === first).toBe(true);
    // Shift+Tab from first lands on prompt container itself, never straight on Deny/Approve
    await tab(true);
    expect(document.activeElement === prompt).toBe(true);
    await tab(true);
    expect(document.activeElement === second).toBe(true);
    prompt.remove();
  });

  it("traps Tab and Shift+Tab synchronously inside the dialog without escaping on first/last stop", async () => {
    const rect = [new page.window.DOMRect(0, 0, 100, 30)] as unknown as DOMRectList;
    Object.defineProperty(page.window.HTMLElement.prototype, "getClientRects", {
      configurable: true,
      value: () => rect,
    });

    await page.render(
      <UiDialog open onClose={() => {}}>
        <UiDialogBody>
          <button type="button" data-id="close">Close</button>
          <input type="text" data-id="field" />
          <button type="button" data-id="submit">Submit</button>
        </UiDialogBody>
      </UiDialog>,
    );

    const popup = document.querySelector<HTMLElement>(".modal")!;
    const closeBtn = document.querySelector<HTMLButtonElement>('[data-id="close"]')!;
    const submitBtn = document.querySelector<HTMLButtonElement>('[data-id="submit"]')!;
    const tab = async (shiftKey = false) => {
      await act(async () => {
        (document.activeElement ?? document.body).dispatchEvent(
          new window.KeyboardEvent("keydown", { key: "Tab", shiftKey, bubbles: true, cancelable: true }),
        );
      });
    };

    await act(async () => { closeBtn.focus(); });
    await tab(true);
    expect(popup.contains(document.activeElement)).toBe(true);
    expect(document.activeElement === submitBtn).toBe(true);

    await tab(false);
    expect(popup.contains(document.activeElement)).toBe(true);
    expect(document.activeElement === closeBtn).toBe(true);
  });

  it("does not hide #root or close on focus-out when another modal opens over UiDialog", async () => {
    let closes = 0;
    const host = document.body.appendChild(document.createElement("div"));
    host.id = "root";
    const covering = host.appendChild(document.createElement("div"));
    covering.setAttribute("role", "dialog");
    covering.setAttribute("aria-modal", "true");
    const coveringBtn = covering.appendChild(document.createElement("button"));
    coveringBtn.type = "button";
    coveringBtn.textContent = "Settings";

    try {
      await page.render(
        <UiDialog open onClose={() => { closes += 1; }}>
          <UiDialogBody><button type="button" data-id="inside">Inside</button></UiDialogBody>
        </UiDialog>,
      );

      expect(host.getAttribute("aria-hidden")).toBeNull();
      const inside = document.querySelector<HTMLButtonElement>('[data-id="inside"]')!;
      await act(async () => { inside.focus(); });
      await act(async () => {
        inside.dispatchEvent(new window.FocusEvent("focusout", { bubbles: true, relatedTarget: coveringBtn }));
        coveringBtn.focus();
        await Promise.resolve();
      });
      expect(closes).toBe(0);
    } finally {
      host.remove();
    }
  });

  it("wires phone Back only when manageBack is enabled and refuses while busy or paused", async () => {
    Object.defineProperty(page.window, "matchMedia", {
      configurable: true,
      writable: true,
      value: (query: string) => ({
        matches: query === sheetHistory.BACK_QUERY,
        addEventListener() {},
        removeEventListener() {},
      }),
    });
    const pushed: unknown[] = [];
    const origPush = window.history.pushState.bind(window.history);
    window.history.pushState = ((state: unknown, ...rest: [string, (string | URL | null)?]) => {
      pushed.push(state);
      return origPush(state, ...rest);
    }) as History["pushState"];

    const back: { current: (() => boolean | void) | null } = { current: null };
    const origBack = sheetHistory.usePhoneSheetBack;
    const backSpy = spyOn(sheetHistory, "usePhoneSheetBack").mockImplementation((onBack, open, stays, returns) => {
      back.current = onBack;
      origBack(onBack, open, stays, returns);
    });

    try {
      await page.render(<UiDialog open onClose={() => {}} manageBack={false}><UiDialogBody>No back</UiDialogBody></UiDialog>);
      expect(pushed).toHaveLength(0);

      let closes = 0;
      await page.render(<UiDialog open onClose={() => { closes += 1; }} paused><UiDialogBody>Paused</UiDialogBody></UiDialog>);
      expect(pushed.length).toBeGreaterThanOrEqual(1);
      expect(back.current?.()).toBe(false);
      expect(closes).toBe(0);

      await page.render(<UiDialog open onClose={() => { closes += 1; }} busy><UiDialogBody>Busy</UiDialogBody></UiDialog>);
      expect(back.current?.()).toBe(false);
      expect(closes).toBe(0);

      await page.render(<UiDialog open onClose={() => { closes += 1; }}><UiDialogBody>With back</UiDialogBody></UiDialog>);
      expect(back.current?.()).toBeUndefined();
      expect(closes).toBe(1);
    } finally {
      backSpy.mockRestore();
      window.history.pushState = origPush;
    }
  });

  it("preserves ConfirmDialog escalation, busy lock and DOM markers", async () => {
    let closed = 0;
    let escalatedRuns = 0;
    let resolveConfirm!: () => void;
    function Harness() {
      const [shown, setShown] = useState(true);
      const count = useRef(0);
      if (!shown) return null;
      return (
        <SettingsProvider>
          <ConfirmDialog
            title="Remove device?"
            body="This disconnects it."
            confirmLabel="Remove"
            onClose={() => { closed += 1; setShown(false); }}
            onConfirm={async () => {
              count.current += 1;
              if (count.current === 1) throw new ApiError("/api/device", 409, "Still active", "BUSY");
              await new Promise<void>((r) => { resolveConfirm = r; });
            }}
            escalation={{
              label: "Force remove",
              code: "BUSY",
              run: async () => {
                escalatedRuns += 1;
                await new Promise<void>((r) => { resolveConfirm = r; });
              },
            }}
          />
        </SettingsProvider>
      );
    }

    await page.render(<Harness />);
    const dialog = document.querySelector<HTMLElement>(".modal.confirm-dialog")!;
    expect(dialog.getAttribute("role")).toBe("alertdialog");
    expect(document.querySelector(".confirm-body")?.textContent).toBe("This disconnects it.");

    const danger = document.querySelector<HTMLButtonElement>(".btn.btn-danger")!;
    await act(async () => { danger.click(); });
    expect(document.querySelector(".confirm-error")?.textContent).toBe("Still active");
    expect(danger.textContent).toBe("Force remove");

    await act(async () => { danger.click(); });
    expect(escalatedRuns).toBe(1);
    expect(danger.disabled).toBe(true);
    // Escape while busy must not close
    await dispatchEscape(dialog);
    expect(closed).toBe(0);

    await act(async () => { resolveConfirm(); });
  });

  it("only dismisses on outside-press when clicking its own Dialog.Viewport scrim, never sibling overlays", async () => {
    let closes = 0;
    const paletteScrim = document.body.appendChild(document.createElement("div"));
    paletteScrim.className = "palette-scrim";
    const paletteButton = paletteScrim.appendChild(document.createElement("button"));
    paletteButton.type = "button";
    paletteButton.textContent = "Filter";

    const pressOutside = async (target: HTMLElement, allEvents = false) => {
      await act(async () => {
        target.dispatchEvent(new page.window.PointerEvent("pointerdown", { button: 0, pointerType: "mouse", bubbles: true, cancelable: true }) as unknown as Event);
        if (allEvents) {
          target.dispatchEvent(new page.window.MouseEvent("mousedown", { button: 0, bubbles: true, cancelable: true }) as unknown as Event);
          target.dispatchEvent(new page.window.MouseEvent("click", { button: 0, bubbles: true, cancelable: true }) as unknown as Event);
        }
      });
    };

    try {
      await page.render(
        <UiDialog open onClose={() => { closes += 1; }}>
          <UiDialogBody><button type="button">Inside</button></UiDialogBody>
        </UiDialog>,
      );

      // Clicking a sibling overlay button or sibling scrim must NOT dismiss the underlying dialog
      await pressOutside(paletteButton, true);
      await pressOutside(paletteScrim, true);
      expect(closes).toBe(0);

      // Clicking the dialog's own Dialog.Viewport scrim DOES dismiss it
      const scrim = document.querySelector<HTMLElement>(".modal-scrim")!;
      await pressOutside(scrim, true);
      expect(closes).toBe(1);

      // Guarded while busy or paused
      await page.render(
        <UiDialog open busy onClose={() => { closes += 1; }}>
          <UiDialogBody><button type="button">Inside</button></UiDialogBody>
        </UiDialog>,
      );
      await pressOutside(document.querySelector<HTMLElement>(".modal-scrim")!, true);
      expect(closes).toBe(1);

      await page.render(
        <UiDialog open paused onClose={() => { closes += 1; }}>
          <UiDialogBody><button type="button">Inside</button></UiDialogBody>
        </UiDialog>,
      );
      await pressOutside(document.querySelector<HTMLElement>(".modal-scrim")!, true);
      expect(closes).toBe(1);
    } finally {
      paletteScrim.remove();
    }
  });

  it("acquires initialFocus synchronously on mount before microtask/rAF, falls back to surface when disabled, and restores opener on close", async () => {
    const opener = document.body.appendChild(document.createElement("button"));
    opener.type = "button";
    opener.textContent = "Open";
    opener.focus();
    expect(document.activeElement).toBe(opener);

    const rafSpy = spyOn(page.window, "requestAnimationFrame").mockImplementation(
      (() => 1) as unknown as typeof page.window.requestAnimationFrame,
    );

    const mountPoint = document.body.appendChild(document.createElement("div"));
    const root = createRoot(mountPoint);

    function Harness({ open, disabled, skipFinal }: { open: boolean; disabled?: boolean; skipFinal?: boolean }) {
      const targetRef = useRef<HTMLButtonElement>(null);
      return (
        <UiDialog
          open={open}
          onClose={() => {}}
          initialFocus={targetRef}
          finalFocus={skipFinal ? () => false : undefined}
        >
          <UiDialogBody>
            <button ref={targetRef} type="button" data-id="target" disabled={disabled}>Target</button>
            <button type="button" data-id="other">Other</button>
          </UiDialogBody>
        </UiDialog>
      );
    }

    try {
      // 1. Synchronous mount with enabled initialFocus target (before any microtask or rAF runs)
      await act(async () => {
        flushSync(() => { root.render(<Harness open />); });
        const target = document.querySelector<HTMLButtonElement>('[data-id="target"]')!;
        const popup = document.querySelector<HTMLElement>(".modal")!;
        expect(popup.contains(document.activeElement)).toBe(true);
        expect(document.activeElement === target).toBe(true);
      });

      // Closing restores focus back to the opener captured before synchronous initialFocus
      await act(async () => { root.render(<Harness open={false} />); });
      await act(async () => { await Promise.resolve(); });
      expect(document.activeElement === opener).toBe(true);

      // 2. Synchronous mount when initialFocus points to a disabled button falls back to the dialog surface
      opener.focus();
      await act(async () => {
        flushSync(() => { root.render(<Harness open disabled />); });
        const fallbackPopup = document.querySelector<HTMLElement>(".modal")!;
        expect(fallbackPopup.contains(document.activeElement)).toBe(true);
        expect(document.activeElement === fallbackPopup).toBe(true);
      });

      // Closing with finalFocus={() => false} leaves focus restoration suppressed
      const elsewhere = document.body.appendChild(document.createElement("button"));
      await act(async () => {
        elsewhere.focus();
        root.render(<Harness open={false} disabled skipFinal />);
      });
      await act(async () => { await Promise.resolve(); });
      expect(document.activeElement === elsewhere).toBe(true);
      elsewhere.remove();
    } finally {
      await act(async () => { root.unmount(); });
      mountPoint.remove();
      opener.remove();
      rafSpy.mockRestore();
    }
  });
});
