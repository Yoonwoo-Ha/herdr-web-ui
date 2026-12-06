import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { Window } from "happy-dom";

const styles = readFileSync(new URL("./styles.css", import.meta.url), "utf8");

/**
 * happy-dom drops `color-mix()` declarations when parsing CSS, so substitute each tint with a
 * distinct rgb() value while keeping every selector, media query, specificity and order verbatim.
 */
function measurableLensCss(css: string): string {
  return css
    .replace(/color-mix\(in srgb,\s*var\(--text\)\s*5%,\s*transparent\)/g, "rgb(5, 5, 5)")
    .replace(/color-mix\(in srgb,\s*var\(--text\)\s*9%,\s*transparent\)/g, "rgb(9, 9, 9)")
    .replace(/@media\s*\(\s*hover:\s*hover\s*\)/g, "@media all")
    .replace(/@media\s*\(\s*max-width:\s*768px\s*\)\s*and\s*\(\s*hover:\s*hover\s*\)/g, "@media (max-width: 768px)")
    .replace(/:hover\b/g, "[data-test-hover]")
    .replace(/:active\b/g, "[data-test-active]");
}

describe("view-switch lens option hover/active bounds (#3466 item 4)", () => {
  it("at <=768px, keeps the 44px touch target while painting hover/active inside the track via ::after", async () => {
    const window = new Window({ width: 760, height: 600 });
    try {
      const style = window.document.createElement("style");
      style.textContent = measurableLensCss(styles);
      window.document.head.appendChild(style);
      const wrap = window.document.createElement("div");
      wrap.className = "view-switch";
      wrap.innerHTML = `<button type="button" class="lens-option is-chat" aria-pressed="true"></button><button type="button" class="lens-option is-terminal" aria-pressed="false"></button>`;
      window.document.body.appendChild(wrap);
      const inactive = wrap.querySelector('.lens-option[aria-pressed="false"]')!;

      // Touch hit target stays 44px tall and square corner ::before stays inset: 0.
      expect(window.getComputedStyle(inactive).height).toBe("44px");
      const rules = [...(style.sheet?.cssRules ?? [])];
      const narrowRules = rules
        .filter((rule) => rule.cssText.includes("max-width: 768px"))
        .map((rule) => rule.cssText)
        .join("\n");
      expect(narrowRules).toContain(".lens-option::before");
      expect(narrowRules).toContain(".lens-option::after");
      expect(narrowRules).toMatch(/\.lens-option::after\s*\{[^}]*pointer-events:\s*none/);
      expect(narrowRules).toMatch(/\.lens-option::after\s*\{[^}]*z-index:\s*-1/);
      expect(narrowRules).toMatch(/\.lens-option\[data-test-hover\]:not\(\[aria-pressed="true"\]\)::after\s*\{[^}]*rgb\(5,\s*5,\s*5\)/);
      expect(narrowRules).toMatch(/\.lens-option\[data-test-active\]:not\(\[aria-pressed="true"\]\)::after\s*\{[^}]*rgb\(9,\s*9,\s*9\)/);

      // The 44px button itself must stay transparent on hover and active at <=768px so no fill overflows the 34px track.
      inactive.setAttribute("data-test-hover", "");
      expect(window.getComputedStyle(inactive).backgroundColor).toBe("transparent");
      inactive.removeAttribute("data-test-hover");
      inactive.setAttribute("data-test-active", "");
      expect(window.getComputedStyle(inactive).backgroundColor).toBe("transparent");
    } finally {
      await window.happyDOM.close();
    }
  });

  it("above 768px, keeps desktop hover and active fills directly on inactive lens options", async () => {
    const window = new Window({ width: 1024, height: 768 });
    try {
      const style = window.document.createElement("style");
      style.textContent = measurableLensCss(styles);
      window.document.head.appendChild(style);
      const wrap = window.document.createElement("div");
      wrap.className = "view-switch";
      wrap.innerHTML = `<button type="button" class="lens-option is-terminal" aria-pressed="false"></button>`;
      window.document.body.appendChild(wrap);
      const inactive = wrap.querySelector(".lens-option")!;

      inactive.setAttribute("data-test-hover", "");
      expect(window.getComputedStyle(inactive).backgroundColor).toBe("rgb(5, 5, 5)");
      inactive.removeAttribute("data-test-hover");
      inactive.setAttribute("data-test-active", "");
      expect(window.getComputedStyle(inactive).backgroundColor).toBe("rgb(9, 9, 9)");
    } finally {
      await window.happyDOM.close();
    }
  });
});
