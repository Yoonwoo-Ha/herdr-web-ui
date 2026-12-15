import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Window } from "happy-dom";
import { compile } from "tailwindcss";

import { LENS_OPTION_CLS } from "./AppHeader.tsx";

const here = dirname(fileURLToPath(import.meta.url));
const styles = readFileSync(resolve(here, "styles.css"), "utf8");
const tailwindEntry = readFileSync(resolve(here, "tailwind.css"), "utf8");

async function compiledLensCss(): Promise<string> {
  const compiler = await compile(tailwindEntry, {
    base: here,
    async loadStylesheet(id, base) {
      const path = id.startsWith("tailwindcss/") ? fileURLToPath(import.meta.resolve(id)) : resolve(base, id);
      return { path, base: dirname(path), content: readFileSync(path, "utf8") };
    },
  });
  const utilities = compiler.build(LENS_OPTION_CLS.split(/\s+/).filter(Boolean));
  const match = /@layer utilities \{([\s\S]*)\n\}\s*(?:@property|@layer properties|$)/.exec(utilities);
  return `${styles}\n${match?.[1] ?? utilities}`;
}

/**
 * happy-dom drops `color-mix()`, nested `@supports` and `@layer` wrappers when parsing CSS, so
 * unwrap Tailwind's `@supports (color: color-mix(...))` fallback and substitute each tint with a
 * distinct rgb() value while keeping every selector, media query, specificity and order verbatim.
 */
function measurableLensCss(css: string): string {
  return css
    .replace(/background:\s*var\(--text\);\s*@supports\s*\([^{]+\)\s*\{\s*background:\s*([^;]+);\s*\}/g, "background: $1;")
    .replace(/color-mix\(in srgb,\s*var\(--text\)\s*5%,\s*transparent\)/g, "rgb(5, 5, 5)")
    .replace(/color-mix\(in srgb,\s*var\(--text\)\s*9%,\s*transparent\)/g, "rgb(9, 9, 9)")
    .replace(/@media\s*\(\s*hover:\s*hover\s*\)/g, "@media all")
    .replace(/@media\s*\(\s*max-width:\s*768px\s*\)\s*and\s*\(\s*hover:\s*hover\s*\)/g, "@media (max-width: 768px)")
    .replace(/@media\s*\(\s*min-width:\s*769px\s*\)\s*and\s*\(\s*hover:\s*hover\s*\)/g, "@media (min-width: 769px)")
    .replace(/@media\s*\(\s*max-width:\s*768px\s*\)/g, "@media (max-width: 768px)")
    .replace(/@media\s*\(\s*min-width:\s*769px\s*\)/g, "@media (min-width: 769px)")
    .replace(/([^\\]):hover\b/g, "$1[data-test-hover]")
    .replace(/([^\\]):active\b/g, "$1[data-test-active]");
}

describe("view-switch lens option hover/active bounds (#3466 item 4)", () => {
  it("at <=768px, keeps the 44px touch target while painting hover/active inside the track via ::after", async () => {
    const css = measurableLensCss(await compiledLensCss());
    const window = new Window({ width: 760, height: 600 });
    try {
      const style = window.document.createElement("style");
      style.textContent = css;
      window.document.head.appendChild(style);
      const wrap = window.document.createElement("div");
      wrap.className = "view-switch";
      wrap.innerHTML = `<button type="button" class="${LENS_OPTION_CLS} is-chat" aria-pressed="true"></button><button type="button" class="${LENS_OPTION_CLS} is-terminal" aria-pressed="false"></button>`;
      window.document.body.appendChild(wrap);
      const inactive = wrap.querySelector('.lens-option[aria-pressed="false"]')!;

      // Touch hit target stays 44px tall and square corner ::before stays inset: 0.
      expect(window.getComputedStyle(inactive).height).toBe("44px");
      const rules = [...(style.sheet?.cssRules ?? [])];
      const narrowRules = rules
        .filter((rule) => rule.cssText.includes("max-width: 768px"))
        .map((rule) => rule.cssText)
        .join("\n");
      expect(narrowRules).toContain("::before");
      expect(narrowRules).toContain("::after");
      expect(narrowRules).toMatch(/::after\s*\{[^}]*pointer-events:\s*none/);
      expect(narrowRules).toMatch(/::after\s*\{[^}]*z-index:\s*-1/);
      expect(narrowRules).toMatch(/\[data-test-hover\]:not\(\[aria-pressed=["']true["']\]\)::after\s*\{[^}]*rgb\(5,\s*5,\s*5\)/);
      expect(narrowRules).toMatch(/\[data-test-active\]:not\(\[aria-pressed=["']true["']\]\)::after\s*\{[^}]*rgb\(9,\s*9,\s*9\)/);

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
    const css = measurableLensCss(await compiledLensCss());
    const window = new Window({ width: 1024, height: 768 });
    try {
      const style = window.document.createElement("style");
      style.textContent = css;
      window.document.head.appendChild(style);
      const wrap = window.document.createElement("div");
      wrap.className = "view-switch";
      wrap.innerHTML = `<button type="button" class="${LENS_OPTION_CLS} is-terminal" aria-pressed="false"></button>`;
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
