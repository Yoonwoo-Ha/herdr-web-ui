import { expect, it } from "bun:test";
import "./electron.test-helpers.ts";

const { placeOf, WIDTH } = await import("./tray.ts"), { loginEntry } = await import("./login-item.ts"), { alertOf } = await import("./alerts.ts"), { lightBar } = await import("./icons.ts"), { HOSTED, Pages } = await import("./pages.ts");
const { wordsIn } = await import("./words.ts");

it("stands under a sign at the top and over one at the bottom, and all of it on that screen", () => {
  const mac = { x: 0, y: 25, width: 1440, height: 875 }, windows = { x: 0, y: 0, width: 1920, height: 1032 };
  expect(placeOf({ x: 1000, y: 0, width: 40, height: 24 }, mac, 300)).toEqual({ x: 1020 - WIDTH / 2, y: 31, width: WIDTH, height: 300 });
  expect(placeOf({ x: 1700, y: 1040, width: 24, height: 24 }, windows, 300)).toEqual({ x: 1712 - WIDTH / 2, y: 1032 - 300 - 6, width: WIDTH, height: 300 });
  expect(placeOf({ x: 1890, y: 1040, width: 24, height: 24 }, windows, 300).x).toBe(1920 - WIDTH - 6);
  // a second screen, to the left of the first
  expect(placeOf({ x: -30, y: 0, width: 24, height: 24 }, { x: -1280, y: 0, width: 1280, height: 900 }, 9_000)).toEqual({ x: -WIDTH - 6, y: 30, width: WIDTH, height: 720 });
  expect(placeOf({ x: 10, y: 0, width: 24, height: 24 }, { x: 0, y: 24, width: 800, height: 300 }, 9_000).height).toBe(288);
});

it("opens at sign-in by a file that names the program whole", () => {
  expect(loginEntry('/home/me/my "$apps"/100% `Ovis`.AppImage', "--hidden")).toContain('Exec="/home/me/my \\\\"\\\\$apps\\\\"/100%% \\\\`Ovis\\\\`.AppImage" --hidden\n');
});

it("takes an alert from a page only whole", () => {
  const alert = { tag: "alone |t1", title: "Fix the cart", text: "Do you want to proceed?", open: "/pane/t1", silent: false };
  expect(alertOf({ ...alert, more: 1 })).toEqual(alert);
  expect(alertOf({ ...alert, title: "a".repeat(500) })?.title).toHaveLength(200);
  for (const wrong of [null, "alert", {}, { ...alert, open: undefined }, { ...alert, silent: "no" }]) expect(alertOf(wrong)).toBeNull();
});

it("reads the colour of the taskbar, which may not be that of the windows", () => {
  expect([lightBar("    SystemUsesLightTheme    REG_DWORD    0x1\r\n"), lightBar("    SystemUsesLightTheme    REG_DWORD    0x0"), lightBar("ERROR: no such value")]).toEqual([true, false, null]);
});

it("knows the pages of Ovis by where they come from: this PC's, that of an account, and no file that one of them shows", () => {
  const pages = new Pages(() => wordsIn("en")), frame = (url: string, origin: string, parent: unknown = null) => ({ url, origin, parent }) as never;
  expect([pages.isOvis("http://127.0.0.1:7317/pane/t1"), pages.isOvis(`${HOSTED}/s/abc/`)]).toEqual([false, true]);
  pages.here = "http://127.0.0.1:7317/";
  expect(["http://127.0.0.1:7317/pane/t1", "http://localhost:7317/", "http://127.0.0.1:5173/", "https://app.ovis.sh.example.com/", "nothing"].map((url) => pages.isOvis(url))).toEqual([true, false, false, false, false]);
  expect(pages.asks(frame("http://127.0.0.1:7317/", "http://127.0.0.1:7317"))).toBe(true);
  // the HTML of a file is drawn in a page of its own with no origin, and a page may be shown inside another
  expect([pages.asks(frame("http://127.0.0.1:7317/v1/page", "null")), pages.asks(frame("http://127.0.0.1:7317/", "http://127.0.0.1:7317", {})), pages.asks(null)]).toEqual([false, false, false]);
});
