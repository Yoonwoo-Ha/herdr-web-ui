import { expect, test } from "bun:test";
import { fc } from "../../shared/property.test-helpers.ts";
import { applyToDocument, sanitizeSettings } from "./settings.ts";
import { themeFor } from "./themeFor.ts";

const size = fc.integer({ min: 12, max: 20 });
const distinctSizes = fc.uniqueArray(size, { minLength: 2, maxLength: 2 });

function withStyles(run: (styles: Map<string, string>) => void): void {
  const saved = [Object.getOwnPropertyDescriptor(globalThis, "document"), Object.getOwnPropertyDescriptor(globalThis, "getComputedStyle")];
  const styles = new Map<string, string>();
  const root = {
    lang: "", dataset: {}, style: {
      setProperty: (key: string, value: string) => { styles.set(key, value); },
      removeProperty: (key: string) => { styles.delete(key); },
    },
  };
  Object.defineProperties(globalThis, {
    document: { configurable: true, value: { documentElement: root, querySelector: () => null } },
    getComputedStyle: { configurable: true, value: () => ({ getPropertyValue: () => "#000" }) },
  });
  try { run(styles); }
  finally {
    ["document", "getComputedStyle"].forEach((key, index) => {
      const descriptor = saved[index];
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
}

function paint(raw: Record<string, unknown>): void {
  const settings = sanitizeSettings(raw);
  applyToDocument(settings, themeFor(settings, "dark"), "en");
}

test("choosing a file font decouples source text from later chat font changes (#2982)", () => {
  withStyles((styles) => {
    fc.assert(fc.property(size, distinctSizes, (file, [chat, changed]) => {
      // #2982 stored the chat anchor alone; current versions store the chat and UI anchors together.
      const choice = { fileFontSize: file, fileFontFrom: chat, fileFontBase: { size: file, chat, ui: 14 }, uiFontSize: 14 };
      paint({ ...choice, chatFontSize: chat });
      const selected = Number(styles.get("--file-source-scale"));
      paint({ ...choice, chatFontSize: changed });
      expect(Number(styles.get("--file-source-scale"))).toBeCloseTo(selected, 12);
    }));
  });
});

test("choosing a file font decouples source text from later interface font changes (#2987)", () => {
  withStyles((styles) => {
    fc.assert(fc.property(size, size, distinctSizes, (file, chat, [ui, changed]) => {
      const choice = { fileFontSize: file, fileFontBase: { size: file, chat, ui }, chatFontSize: chat };
      const sourceSize = () => Number(styles.get("--file-source-scale")) * Number(styles.get("--ui-scale"));
      paint({ ...choice, uiFontSize: ui });
      const selected = sourceSize();
      paint({ ...choice, uiFontSize: changed });
      expect(sourceSize()).toBeCloseTo(selected, 12);
    }));
  });
});
