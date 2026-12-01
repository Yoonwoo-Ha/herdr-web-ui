// Run by browserCdp.test.ts as an Electron main process: the built-in browser and its agents' endpoint, steered by lines on stdin.
import { app, BrowserWindow } from "electron";
import { createInterface } from "node:readline";
import { join } from "node:path";
import { BrowserCdpDoor } from "./browserCdp.ts";
import { BrowserTabs } from "./browserTabs.ts";

const root = process.env["OVIS_TEST_ROOT"]!;
app.setPath("userData", join(root, "user-data"));

void app.whenReady().then(async () => {
  const window = new BrowserWindow({ show: false, width: 900, height: 700 });
  const tabs = new BrowserTabs(() => window, { blocked: ["b.localhost"], ovis: [] }, join(root, "downloads"), () => {});
  const door = new BrowserCdpDoor(() => tabs, join(root, "tokens"), join(root, "user-data", "browser", "cdp.json"));
  await door.start();
  createInterface({ input: process.stdin }).on("line", (line) => {
    const [command, id] = line.split(" ");
    if (command === "hold") tabs.hold(Number(id), true);
    if (command === "release") tabs.hold(Number(id), false);
    if (command === "list") console.log(`TABS ${JSON.stringify(tabs.list())}`);
    if (command === "window") {
      // the Ovis window's own target id, which an agent's tab session must never reach
      if (!window.webContents.debugger.isAttached()) window.webContents.debugger.attach("1.3");
      void (window.webContents.debugger.sendCommand("Target.getTargetInfo") as Promise<{ targetInfo: { targetId: string } }>).then(({ targetInfo }) => console.log(`WINDOW ${targetInfo.targetId}`));
    }
    if (command === "thumb") void tabs.thumbnail(Number(id)).then((picture) => console.log(`THUMB ${picture?.length ?? 0}`));
    if (command === "quit") app.quit();
    console.log(`DONE ${line}`);
  });
  console.log(`READY ${door.address}`);
});
