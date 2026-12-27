import { expect, it } from "bun:test";
import { join } from "node:path";
import { korean } from "./reasons.ts";

/** Where what a change of the workspaces is refused with comes from, and what a restore and a PC behind this one are. */
const SERVER = "../server", HOST = "../../apps/host";
const FILES = [...["work", "worktrees", "core-change", "core-line", "herdr", "herdr-ids", "ask"].map((name) => `${SERVER}/${name}.ts`), "../protocol/shape.ts", `${HOST}/core/stopped-sessions.ts`, `${HOST}/services/machines/next-pcs.ts`];
/** An error that is made there, and an answer. */
const SAID = [/new (?:Error|Refusal)\((?:"([^"]+)"|`([^`]+)`)(?!, "unsure")/g, /\bfail\((?:\d+, "\w+", )?(?:"([^"]+)"|`([^`]+)`)/g, /\bmessage: (?:"([^"]+)"|`([^`]+)`)/g];
/** These have words of their own, by their code (worktree.tsx, screens/delete-worktree.tsx). */
const CODED = /^fatal: invalid reference|contains modified or untracked files$/;

it("has every sentence with which this PC refuses a change of its workspaces", async () => {
  const said = (await Promise.all(FILES.map(async (name) => {
    const text = await Bun.file(join(import.meta.dirname, name)).text(), all = SAID.flatMap((made) => [...text.matchAll(made)]).map(([, plain, made]) => (plain ?? made!).replace(/\$\{ms\}/g, "9").replace(/\$\{[^}]*\}/g, "x"));
    // the runtime's own method stands before what is said of asking it
    return name === `${SERVER}/ask.ts` ? all.filter((one) => !one.startsWith("x: ")).map((one) => `pane.read: ${one}`) : all;
  }))).flat().filter((one) => !one.includes("${") && !CODED.test(one));
  expect(said.length).toBeGreaterThan(45);
  expect(said.filter((one) => !/[가-힣]/.test(korean(one)))).toEqual([]);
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
