import { deepEqual } from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import type { Ways } from "./ways.ts";
import { see, until } from "./ways.ts";

/** What herdr and herdr-core sent for a scene, and what the runtime itself said the screen shows at its end. */
interface Recording { size: { cols: number; rows: number }; screen: string; events: ([ms: number, kind: "o", data: string] | [ms: number, kind: "r", size: [number, number]])[] }

const FOLDER = join(import.meta.dirname, "recordings");
/**
 * The rows that are not what the runtime says the screen shows, from the last one up. herdr-core says a line that takes
 * several rows as one (`joins`), and as many lines as there are rows, so that the first are out of sight where it is `full`.
 */
function differ(rows: string[], lines: string[], columns: number, joins: boolean, full: boolean): { shown: string; said: string }[] {
  const left = [...rows], wrong: { shown: string; said: string }[] = [];
  for (const line of [...lines].reverse()) {
    const said = line.trimEnd(), last = left.pop();
    if (last === undefined) {
      if (joins && full) break;
      wrong.push({ shown: "(no row)", said });
      continue;
    }
    let shown = last.trimEnd();
    while (joins && shown.length < said.length && left.at(-1)?.trim()) {
      const row = left.pop()!;
      // a letter of two columns that finds no room at the end of a row leaves a blank there
      shown = `${said.endsWith(row + shown) ? row : row.replace(/ $/, "")}${shown}`.trimEnd();
    }
    // whole rows of the first line can be out of sight, and no part of one
    const cut = joins && full && left.length === 0 && shown !== "" && said.endsWith(shown) && Bun.stringWidth(said) - Bun.stringWidth(shown) >= columns - 1;
    if (shown !== said && !cut) wrong.push({ shown, said });
  }
  return [...wrong, ...left.map((shown) => ({ shown, said: "(no line)" }))];
}

/** The lines of a text down to its last word. How many rows a picture takes hangs on the letters of the device. */
const linesOf = (text: string, pictures: boolean): string[] => text.normalize("NFC").trimEnd().split("\n").filter((line) => !pictures || line.trim());

/** Real output of both runtimes, in the size of a phone and of a PC: the screen has to show what the runtime says it does. */
export const RECORDED_WAYS: Ways = Object.fromEntries(readdirSync(FOLDER).map((file) => [`recorded: ${file.replace(".json.gz", "")}`, {
  // wide enough for every column whatever the letters measure: what is folded shows in place of these rows
  size: file.includes("phone") ? { width: 480, height: 844 } : { width: 1440, height: 900 },
  walk: async ({ page, pc, pcs, open }) => {
    const { size: { cols, rows }, screen, events } = JSON.parse(gunzipSync(await Bun.file(join(FOLDER, file)).bytes()).toString()) as Recording, herdr1 = file.includes("herdr1");
    // on a PC with herdr-core the old lines and the pictures are kept here
    const [terminal, address] = herdr1 ? [pc.terminal("pay"), "/pane/pay/terminal"] : [pcs.get("mini")!.terminal("flag"), "/pc/mini/pane/flag/terminal"];
    terminal.grid = { columns: cols, rows };
    // another size meanwhile is a whole new screen for who looks, and no output: only the last one counts
    const output = events.flatMap(([, kind, data]) => kind === "o" ? [data] : []);
    await open(address);
    await see(page.locator("section.terminal .ghostty-text"));
    for (const part of output) terminal.print(part);
    const pictures = file.startsWith("pictures"), said = linesOf(herdr1 ? screen.replace("हिन्दी", "हि  ") : screen, pictures);
    const look = async () => {
      // Claude's record and pause signs are asked for as text where they are drawn, which is a sign more in the row
      const shown = (await page.locator("section.terminal .ghostty-text .ghostty-row").allTextContents()).map((row) => row.replaceAll(/([\u23f8\u23fa])\ufe0e/g, "$1"));
      // it has another size until the first word of the PC
      return shown.length !== rows ? [{ shown: `${shown.length} rows`, said: `${rows} rows` }] : differ(linesOf(shown.join("\n"), pictures), said, cols, !herdr1, shown.at(-1)!.trim() !== "");
    };
    let wrong = [{ shown: "(nothing yet)", said: "" }];
    await until(async () => (wrong = await look()).length === 0).catch(() => {});
    deepEqual(wrong, []);
  },
} satisfies Ways[string]]));
