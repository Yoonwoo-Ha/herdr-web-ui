import { afterEach, expect, test } from "bun:test";
import { GhosttyTerminal } from "./terminal.ts";

interface MinimalEl {
  style: Record<string, string>;
  children: MinimalEl[];
  replaceChildren(...nodes: MinimalEl[]): void;
}

const originalDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
const originalRaf = Object.getOwnPropertyDescriptor(globalThis, "requestAnimationFrame");
const originalCaf = Object.getOwnPropertyDescriptor(globalThis, "cancelAnimationFrame");

afterEach(() => {
  if (originalDocument) Object.defineProperty(globalThis, "document", originalDocument);
  else delete (globalThis as { document?: unknown }).document;
  if (originalRaf) Object.defineProperty(globalThis, "requestAnimationFrame", originalRaf);
  else delete (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame;
  if (originalCaf) Object.defineProperty(globalThis, "cancelAnimationFrame", originalCaf);
  else delete (globalThis as { cancelAnimationFrame?: unknown }).cancelAnimationFrame;
});

test("a throwing write callback does not strand a reentrant write behind it and releases consumed payloads", async () => {
  const term = new GhosttyTerminal({ cols: 20, rows: 4 });
  // Drive drainWrites directly in failed mode so callbacks run synchronously without browser DOM setup.
  const priv = term as unknown as {
    pending: boolean;
    failed: unknown;
    writes: ({ data: string | Uint8Array; callback?: () => void } | undefined)[];
    drainWrites(): void;
  };
  priv.pending = false;
  priv.failed = new Error("offline");

  const calls: string[] = [];
  const done = Promise.withResolvers<void>();
  const firstPayload = new Uint8Array([1, 2, 3]);
  term.write(firstPayload, () => {
    calls.push("A");
    // Reentrant write while inDrain === true, then throw.
    term.write("B", () => {
      calls.push("B");
      done.resolve();
    });
    expect(priv.writes[0]).toBeUndefined();
    throw new Error("boom");
  });
  term.write("C", () => { calls.push("C"); });

  expect(() => priv.drainWrites()).toThrow("boom");
  await done.promise;
  expect(calls).toEqual(["A", "C", "B"]);
  term.dispose();
});

test("changing theme and clearing selection before the next draw still clears the selection layer", () => {
  Object.defineProperty(globalThis, "requestAnimationFrame", { configurable: true, value: () => 1 });
  Object.defineProperty(globalThis, "cancelAnimationFrame", { configurable: true, value: () => {} });
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: {
      visibilityState: "visible",
      addEventListener() {},
      removeEventListener() {},
      createElement: () => {
        const el: MinimalEl = {
          style: {},
          children: [],
          replaceChildren(...nodes: MinimalEl[]) { el.children = nodes; },
        };
        return el;
      },
    },
  });
  const term = new GhosttyTerminal({ cols: 20, rows: 4 });
  const layer: MinimalEl = {
    style: {},
    children: [],
    replaceChildren(...nodes: MinimalEl[]) { layer.children = nodes; },
  };
  const priv = term as unknown as {
    selectionLayer: MinimalEl;
    dims: { cell: { width: number; height: number } };
    drawSelection(selected: (y: number) => readonly [number, number] | null, hasSelection: boolean): void;
  };
  priv.selectionLayer = layer;
  priv.dims = { cell: { width: 8, height: 16 } };

  // Paint one selection rectangle.
  priv.drawSelection((y) => (y === 0 ? [0, 5] : null), true);
  expect(layer.children).toHaveLength(1);

  // Change theme, then clear selection before drawSelection runs.
  term.options.theme = { background: "#111111", foreground: "#eeeeee", selectionBackground: "#334455" };
  priv.drawSelection(() => null, false);
  expect(layer.children).toHaveLength(0);

  // Paint again, change theme, then move selection offscreen (hasSelection=true, zero visible spans).
  priv.drawSelection((y) => (y === 0 ? [0, 5] : null), true);
  expect(layer.children).toHaveLength(1);
  term.options.theme = { background: "#222222", foreground: "#dddddd", selectionBackground: "#445566" };
  priv.drawSelection(() => null, true);
  expect(layer.children).toHaveLength(0);
  term.dispose();
});
