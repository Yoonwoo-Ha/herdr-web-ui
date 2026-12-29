import { expect, it } from "bun:test";
import { omo } from "./agent.ts";

it("knows its own command from pi's, however it was installed", () => {
  const modules = "/home/a/.bun/install/global/node_modules";
  for (const command of [
    ["/home/a/.omo/binary-runtime/5.1.188/omo", "--model", "x"],
    ["node", "--enable-source-maps", `${modules}/omo-ai/bin/omo.js`],
    ["C:\\Users\\a\\.bun\\bin\\omo.exe"],
    ["/home/a/.bun/bin/bun", `${modules}/@code-yeongyu/senpi/dist/bundle/cli.js`, "--extension", `${modules}/omo-ai/plugin`],
  ]) expect([command, omo.builtOn!.runs(command)]).toEqual([command, true]);
  for (const command of [["pi"], ["pi", "omo"], ["node", "/usr/lib/node_modules/@earendil-works/pi/dist/cli.js"], []])
    expect([command, omo.builtOn!.runs(command)]).toEqual([command, false]);
});
