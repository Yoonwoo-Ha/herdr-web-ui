import { expect, it } from "bun:test";

it("clears --top on iPhone rotation and iPad orientation change while keeping windowed iPad offset", async () => {
  const view = Object.assign(new EventTarget(), { width: 874, scale: 1 });
  const orientation = Object.assign(new EventTarget(), { type: "landscape-primary" });
  const props = new Map<string, string>();
  const screen = { width: 402, height: 874, orientation };
  let standalone = true;
  const win = Object.assign(new EventTarget(), { visualViewport: view, innerWidth: 874, innerHeight: 402 });
  const doc = {
    documentElement: {
      style: {
        setProperty: (name: string, value: string) => { props.set(name, value); },
        removeProperty: (name: string) => { props.delete(name); },
      },
    },
  };
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const setGlobal = (name: string, value: unknown): void => {
    saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  };
  setGlobal("window", win);
  setGlobal("screen", screen);
  setGlobal("document", doc);
  setGlobal("CSS", { supports: (q: string) => q === "anchor-name: --a" });
  setGlobal("matchMedia", () => ({ get matches() { return standalone; } }));
  setGlobal("innerWidth", 874);
  setGlobal("innerHeight", 402);

  try {
    await import("./window-buttons.ts");

    // 1. iPhone 18 Pro (402x874) rotated landscape -> portrait: iOS fires visualViewport resize BEFORE screen.orientation change
    view.width = 402;
    view.dispatchEvent(new Event("resize"));
    orientation.type = "portrait-primary";
    orientation.dispatchEvent(new Event("change"));
    expect(props.get("--top")).toBeUndefined();

    // 2. Windowed iPad (768x1024) keeps --top scaled to page zoom
    screen.width = 768;
    screen.height = 1024;
    orientation.type = "portrait-primary";
    view.width = 500;
    view.scale = 1;
    view.dispatchEvent(new Event("resize"));
    expect(props.get("--top")).toBe("36px");
    view.scale = 1.5;
    view.width = 400;
    view.dispatchEvent(new Event("resize"));
    expect(props.get("--top")).toBe("24px");

    // 3. Full-screen iPad rotated landscape -> portrait: resize arrives while orientation is still landscape, then change arrives
    view.scale = 1;
    orientation.type = "landscape-primary";
    view.width = 1024;
    view.dispatchEvent(new Event("resize"));
    expect(props.get("--top")).toBeUndefined();
    view.width = 768;
    view.dispatchEvent(new Event("resize"));
    orientation.type = "portrait-primary";
    orientation.dispatchEvent(new Event("change"));
    expect(props.get("--top")).toBeUndefined();

    // 4. Non-standalone iPad never sets --top
    standalone = false;
    view.width = 500;
    view.dispatchEvent(new Event("resize"));
    expect(props.get("--top")).toBeUndefined();
  } finally {
    for (const [name, desc] of saved) {
      if (desc) Object.defineProperty(globalThis, name, desc);
      else Reflect.deleteProperty(globalThis, name);
    }
  }
});
