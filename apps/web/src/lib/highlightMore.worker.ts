// The languages the page does not load itself (apps/web/src/lib/highlightMore.ts), served as highlight.worker.ts serves the others.
import { highlightMoreRuns } from "./highlightMore.ts";
import type { Runs } from "./highlightRuns.ts";
import { serveOffThread } from "./offThread.ts";

serveOffThread<{ source: string; language: string }, Runs>(({ source, language }) => {
  const runs = highlightMoreRuns(source, language);
  return { result: runs, transfer: [runs.lengths.buffer, runs.roles.buffer] };
});
