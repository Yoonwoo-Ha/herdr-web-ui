import { expect, it, mock } from "bun:test";
import { drawnMermaid } from "./mermaidCache.ts";

it("keeps no diagram drawn while another theme was set", async () => {
  const documentBefore = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", { configurable: true, value: { getElementById: () => null } });
  let themes: string[] = [];
  let finishSlow: (() => void) | undefined;
  mock.module("mermaid", () => ({
    default: {
      initialize: ({ theme }: { theme: string }) => { themes.push(theme); },
      // Mermaid queues a render, and draws it with the theme set when its turn comes
      render: (_id: string, source: string) => source === "slow"
        ? new Promise<{ svg: string }>((resolve) => { finishSlow = () => resolve({ svg: `<svg>${themes.at(-1)}</svg>` }); })
        : Promise.resolve({ svg: `<svg>${themes.at(-1)}</svg>` }),
    },
  }));
  try {
    const { renderMermaid } = await import("./mermaid.ts");
    const slow = renderMermaid("slow", false);
    expect(await renderMermaid("fast", true)).toBe("<svg>dark</svg>");
    finishSlow?.();
    expect(await slow).toBe("<svg>dark</svg>");
    expect(drawnMermaid("slow", false)).toBeNull();
    expect(drawnMermaid("fast", true)).toBe("<svg>dark</svg>");
  } finally {
    themes = [];
    if (documentBefore) Object.defineProperty(globalThis, "document", documentBefore);
    else Reflect.deleteProperty(globalThis, "document");
    mock.restore();
  }
});

it("renders concurrent diagrams without removing another render's container", async () => {
  const containers = new Map<string, { remove: () => void }>();
  const documentBefore = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: {
      getElementById: (id: string) => containers.get(id) ?? null,
      querySelectorAll: () => [...containers.values()],
    },
  });

  let finishSecond: (() => void) | undefined;
  mock.module("mermaid", () => ({
    default: {
      initialize: () => {},
      render: (id: string, source: string) => {
        const containerId = `d${id}`;
        containers.set(containerId, { remove: () => { containers.delete(containerId); } });
        if (source === "first") return Promise.resolve({ svg: "<svg>first</svg>" });
        return new Promise<{ svg: string }>((resolve, reject) => {
          finishSecond = () => containers.has(containerId)
            ? resolve({ svg: "<svg>second</svg>" })
            : reject(new Error("another render removed this diagram's container"));
        });
      },
    },
  }));

  try {
    const { renderMermaid } = await import("./mermaid.ts");
    const first = renderMermaid("first", true);
    const second = renderMermaid("second", true);
    expect(await first).toBe("<svg>first</svg>");
    finishSecond?.();
    expect(await second).toBe("<svg>second</svg>");
    expect(containers.size).toBe(0);
  } finally {
    if (documentBefore) Object.defineProperty(globalThis, "document", documentBefore);
    else Reflect.deleteProperty(globalThis, "document");
    mock.restore();
  }
});
