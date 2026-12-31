import { expect, it } from "bun:test";
import { join } from "node:path";
import { translated } from "./reasons.ts";

const korean = (why: string): string => translated(why, "ko");
/** Where what a change of the workspaces is refused with comes from, and what a restore and a PC behind this one are. */
const SERVER = "../../../packages/api", HOST = "../../host";
const FILES = [...["work", "worktrees", "closing", "core-change", "core-line", "herdr", "herdr-ids", "ask"].map((name) => `${SERVER}/${name}.ts`), "../../../packages/wire/shape.ts", `${HOST}/core/stopped-sessions.ts`, `${HOST}/services/machines/next-pcs.ts`];
/** An error that is made there, and an answer. */
const SAID = [/new (?:Error|Refusal)\((?:"([^"]+)"|`([^`]+)`)(?!, "unsure")/g, /\bfail\((?:\d+, "\w+", )?(?:"([^"]+)"|`([^`]+)`)/g, /\bmessage: (?:"([^"]+)"|`([^`]+)`)/g];
/** These have words of their own, by their code (worktree.tsx, screens/delete-worktree.tsx, screens/tabs.tsx). */
const CODED = /^fatal: invalid reference|contains modified or untracked files$|^x\.$/;

it("has every sentence with which this PC refuses a change of its workspaces", async () => {
  const said = (await Promise.all(FILES.map(async (name) => {
    const text = await Bun.file(join(import.meta.dirname, name)).text(), all = SAID.flatMap((made) => [...text.matchAll(made)]).map(([, plain, made]) => (plain ?? made!).replace(/\$\{ms\}/g, "9").replace(/\$\{[^}]*\}/g, "x"));
    // the runtime's own method stands before what is said of asking it
    return name === `${SERVER}/ask.ts` ? all.filter((one) => !one.startsWith("x: ")).map((one) => `pane.read: ${one}`) : all;
  }))).flat().filter((one) => !one.includes("${") && !CODED.test(one));
  expect(said.length).toBeGreaterThan(45);
  expect(said.filter((one) => !/[가-힣]/.test(korean(one)))).toEqual([]);
  expect(said.filter((one) => !/[ぁ-ん]/.test(translated(one, "ja")))).toEqual([]);
  expect(said.filter((one) => !/[一-龠]/.test(translated(one, "zh")) || /[ぁ-ん가-힣]/.test(translated(one, "zh")))).toEqual([]);
});

it("has every sentence with which a terminal is not opened", () => {
  // what herdr said last, and the system, stay as they are
  const said = ["herdr ended without showing this terminal", "herdr ended without showing this terminal: Error: client protocol 16", "herdr-core 0.1.9 is too old to show a terminal here: 0.1.17 or later does"];
  for (const language of ["ko", "ja", "zh"] as const) expect(said.filter((one) => translated(one, language) === one)).toEqual([]);
  expect(korean(said[1]!)).toEndWith(": Error: client protocol 16");
});

it("has every sentence with which herdr's panes are not moved", async () => {
  const text = await Bun.file(join(import.meta.dirname, SERVER, "herdr-put.ts")).text(), said = [...[...text.matchAll(/export const ([A-Z]+ = "[^"]+"(?:, )?)+/g)].flatMap(([all]) => [...all.matchAll(/"([^"]+)"/g)].map(([, one]) => one!)), "The terminals did not answer", "The terminals did not answer, and it is where it was", "It went right of it, not left of", "It went under it, not above"];
  expect(said.length).toBe(10);
  for (const language of ["ko", "ja", "zh"] as const) expect(said.filter((one) => translated(one, language) === one)).toEqual([]);
});

it("names what the sentence names, and gives the reason behind it in Korean too", () => {
  expect(["There is no folder /home/me/$1 shop", "There is no folder /home/me/notes…", "There is no pane w1:p2", "There is no tab t1", "There is no gemini on this PC",
    "The new terminal is open, but nothing was started in it: its shell went to /srv", "The new terminal is open, but nothing was started in it: pane.read: no such pane",
    "shop is also open in one, two. Close that first", "fatal: a branch named 'x' already exists", "Preparing worktree (checking out 'x')\nfatal: 'x' is already used by worktree at '/home/me/x'"].map(korean)).toEqual([
    "폴더가 없어요: /home/me/$1 shop", "폴더가 없어요: /home/me/notes…", "이제 없는 패널이에요.", "이제 없는 탭이에요.", "이 PC에 없는 프로그램이에요: gemini",
    "새 터미널은 열었지만 안에서 아무것도 시작하지 못했어요. 셸이 다른 폴더로 갔어요: /srv", "새 터미널은 열었지만 안에서 아무것도 시작하지 못했어요. pane.read: no such pane",
    "다른 곳에서도 열려 있어요. 먼저 닫으세요: one, two", "fatal: a branch named 'x' already exists", "x 브랜치는 이미 다른 체크아웃에 있어요. 그 폴더에서 시작하세요: /home/me/x",
  ]);
});

it("names the same in Japanese and in Chinese", () => {
  const said = ["The checkout is at /srv/x, but no terminal opened in it: its shell went to /srv", "herdr-core 1.2.0 of mac is too old: 1.4.0 or later is needed there"];
  expect(said.map((one) => translated(one, "ja"))).toEqual(["チェックアウトは /srv/x にありますが、ターミナルを開けませんでした。シェルが別のフォルダーに移動しました: /srv", "そのコンピューターの herdr-core は古いバージョンです（mac、1.2.0）。1.4.0 以降が必要です。"]);
  expect(said.map((one) => translated(one, "zh"))).toEqual(["检出位于 /srv/x，但未能在其中打开终端。Shell 转到了其他文件夹：/srv", "那台电脑的 herdr-core 版本过旧（mac，1.2.0）。需要 1.4.0 或更高版本。"]);
});
