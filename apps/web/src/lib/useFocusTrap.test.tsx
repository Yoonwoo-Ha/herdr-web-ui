import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Dialog } from "@base-ui/react/dialog";
import { act, type ReactNode } from "react";

import { UiDialog } from "../components/ui/Dialog.tsx";
import { openPage, type Page } from "./page.fixture.ts";
import { useFocusTrap } from "./useFocusTrap.ts";

/** A surface on `useFocusTrap` in a Base UI portal, as the setup guide draws its own. */
function TrapSurface({ name, children }: { name: string; children: ReactNode }) {
  const surface = useFocusTrap<HTMLDivElement>(true);
  return <Dialog.Popup ref={surface} data-surface={name} aria-modal="true" initialFocus={false} finalFocus={false} tabIndex={-1}>{children}</Dialog.Popup>;
}

function PortaledTrap({ name, children }: { name: string; children: ReactNode }) {
  return <Dialog.Root open modal={false} disablePointerDismissal>
    <Dialog.Portal><TrapSurface name={name}>{children}</TrapSurface></Dialog.Portal>
  </Dialog.Root>;
}

const SURFACES: readonly { what: string; Surface: (props: { children: ReactNode }) => ReactNode }[] = [
  { what: "a surface on useFocusTrap", Surface: ({ children }) => <PortaledTrap name="one">{children}</PortaledTrap> },
  { what: "UiDialog", Surface: ({ children }) => <UiDialog open onClose={() => {}}>{children}</UiDialog> },
];

describe("Tab in a modal surface", () => {
  let page: Page;

  beforeEach(() => {
    page = openPage("http://localhost:7317/");
    Object.defineProperty(page.window, "matchMedia", {
      configurable: true, writable: true,
      value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    });
    const box = [new page.window.DOMRect(0, 0, 100, 30)] as unknown as DOMRectList;
    Object.defineProperty(page.window.HTMLElement.prototype, "getClientRects", { configurable: true, value: () => box });
  });
  afterEach(async () => { await page.close(); });

  const at = (id: string): HTMLElement => document.querySelector<HTMLElement>(`[data-id="${id}"]`)!;
  const focused = (): string | null => document.activeElement?.getAttribute("data-id") ?? document.activeElement?.className ?? null;
  const tab = async (shiftKey = false): Promise<Event> => {
    const event = new window.KeyboardEvent("keydown", { key: "Tab", shiftKey, bubbles: true, cancelable: true });
    await act(async () => { (document.activeElement ?? document.body).dispatchEvent(event); });
    return event;
  };
  const waitingPrompt = (): HTMLElement => {
    const prompt = document.body.appendChild(document.createElement("div"));
    prompt.className = "relay-pairing-prompt";
    prompt.tabIndex = -1;
    prompt.scrollIntoView = () => {};
    return prompt;
  };

  for (const { what, Surface } of SURFACES) {
    it(`goes round its own stops, both ways, in ${what}`, async () => {
      await page.render(<><button type="button" data-id="behind">Behind</button><Surface>
        <button type="button" data-id="first">First</button><input data-id="field" /><button type="button" data-id="last">Last</button>
      </Surface></>);
      await act(async () => { at("last").focus(); });
      expect((await tab()).defaultPrevented).toBe(true);
      expect(focused()).toBe("first");
      await tab(true);
      expect(focused()).toBe("last");
      await tab(true);
      expect(focused()).toBe("field");
    });

    it(`passes over what the browser refuses the focus, in ${what}`, async () => {
      await page.render(<Surface>
        <button type="button" data-id="first">First</button>
        <button type="button" data-id="disabled" disabled>Disabled</button>
        <fieldset disabled><button type="button" data-id="in-disabled-fieldset">Held</button></fieldset>
        <div inert><button type="button" data-id="inert">Inert</button></div>
        <button type="button" data-id="last">Last</button>
      </Surface>);
      await act(async () => { at("first").focus(); });
      await tab();
      expect(focused()).toBe("last");
    });

    // Base UI takes a portal's controls out of the Tab order when the focus leaves it, and keeps what they had in
    // `data-tabindex`: the way back from a device waiting for approval found no stop in the surface.
    it(`comes back from a device waiting for approval into ${what}`, async () => {
      await page.render(<Surface>
        <button type="button" data-id="first">First</button><button type="button" data-id="last">Last</button>
      </Surface>);
      const prompt = waitingPrompt();
      try {
        await act(async () => {
          at("last").focus();
          at("last").dispatchEvent(new window.FocusEvent("focusout", { bubbles: true, relatedTarget: prompt }));
          prompt.focus();
        });
        expect(at("first").getAttribute("tabindex")).toBe("-1");
        await tab();
        expect(focused()).toBe("first");
      } finally {
        prompt.remove();
      }
    });
  }

  it("stays in the surface that holds the focus, though another opened after it", async () => {
    await page.render(<>
      <PortaledTrap name="under"><button type="button" data-id="under-first">First</button><button type="button" data-id="under-last">Last</button></PortaledTrap>
      <PortaledTrap name="over"><button type="button" data-id="over-only">Over</button></PortaledTrap>
    </>);
    await act(async () => { at("under-last").focus(); });
    await tab();
    expect(focused()).toBe("under-first");
  });

  it("leaves the key to a page that takes keys of its own", async () => {
    await page.render(<PortaledTrap name="one">
      <button type="button" data-id="first">First</button><div data-remote-keys=""><button type="button" data-id="remote">Remote</button></div>
    </PortaledTrap>);
    await act(async () => { at("remote").focus(); });
    expect((await tab()).defaultPrevented).toBe(false);
    expect(focused()).toBe("remote");
  });
});
