import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { act, useRef, useState } from "react";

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

      // focus inside another aria-modal surface
      const other = document.body.appendChild(document.createElement("div"));
      other.setAttribute("aria-modal", "true");
      const otherBtn = other.appendChild(document.createElement("button"));
      await act(async () => { otherBtn.focus(); });
      await dispatchEscape(otherBtn);
      expect(closes).toBe(0);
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

      // normal Escape closes and stops propagation
      windowEscapes = 0;
      await dispatchEscape(input);
      expect(closes).toBe(1);
      expect(windowEscapes).toBe(0);
    } finally {
      window.removeEventListener("keydown", onWindowEscape);
    }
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
    expect(document.activeElement).toBe(prompt);
    await tab(false);
    expect(document.activeElement).toBe(approve);
    await tab(false);
    expect(document.activeElement).toBe(deny);
    await tab(false);
    expect(document.activeElement).toBe(first);
    // Shift+Tab from first lands on prompt container itself, never straight on Deny/Approve
    await tab(true);
    expect(document.activeElement).toBe(prompt);
    await tab(true);
    expect(document.activeElement).toBe(second);
    prompt.remove();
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
});
