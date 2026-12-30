import { expect, it } from "bun:test";
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FILE_NOT_GIVEN } from "../../../../packages/protocol/browser-panel.ts";
import { withTempDir } from "../../../../packages/protocol/fs-test-helpers.ts";
import { ActionFailed } from "./page-acts.ts";
import { handsOf } from "./page-hands.ts";

it.skipIf(process.platform === "win32")("gives an agent's page a file by its whole path, and none that Ovis keeps to itself, wherever a link says that it is", () => withTempDir("ovis-hands-", async (given) => {
  const dir = realpathSync(given), own = join(dir, "state"), hands = handsOf([own]);
  mkdirSync(own);
  for (const name of ["cv.pdf", ".env", "server.key", "state/devices"]) writeFileSync(join(dir, name), "a");
  symlinkSync(join(own, "devices"), join(dir, "harmless.pdf"));
  expect(await hands(join(dir, "cv.pdf"))).toBe(join(dir, "cv.pdf"));
  const why = (path: string): Promise<string> => hands(path).then(() => "given", (error: unknown) => error instanceof ActionFailed ? error.message : `not told: ${String(error)}`);
  for (const name of [".env", "server.key", "state/devices", "harmless.pdf"]) expect([name, await why(join(dir, name))]).toEqual([name, FILE_NOT_GIVEN.secret]);
  expect([await why("cv.pdf"), await why(join(dir, "none.pdf")), await why(dir)]).toEqual([FILE_NOT_GIVEN.path, FILE_NOT_GIVEN.missing, FILE_NOT_GIVEN.ordinary]);
}));
