import { Files, Refused } from "../../../../packages/api/files.ts";
import { FILE_NOT_GIVEN } from "../../../../packages/protocol/browser-panel.ts";
import { ActionFailed } from "./page-acts.ts";

/**
 * Which files of this PC an agent may give a web page: those that Ovis gives a person too, so no keys, no `.env` and nothing out of the
 * folders in `kept`, where it has its own records. A page may ask for any file in its own words, and an agent may believe it.
 */
export function handsOf(kept: readonly string[]): (path: string) => Promise<string> {
  const files = new Files(kept);
  return async (path) => {
    // it is whole: the folder that the agent is in by now is known to nobody for sure
    try { return await files.handed(path, ""); } catch (error) {
      const code = error instanceof Refused ? error.code : "";
      throw new ActionFailed(FILE_NOT_GIVEN[code === "invalid" ? "path" : code === "secret" ? "secret" : code === "no_file" || code === "linked" ? "ordinary" : "missing"]);
    }
  };
}
