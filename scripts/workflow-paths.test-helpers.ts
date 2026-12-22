import { triggerFilter, type Workflow } from "./shell-workflow-rules.ts";
import { importClosure, read } from "./source-scan.ts";

/**
 * Of the repository files `runs` and those each of them imports itself, the ones no `pull_request` path of `workflow`
 * matches: a pull request that changes only such a file does not start the workflow. Of several patterns that match a
 * file the last one decides, and one with a `!` in front takes it out.
 */
export function outsidePaths(workflow: Workflow, runs: readonly string[]): string[] {
  const paths = (workflow.on["pull_request"] as { paths: string[] }).paths.map((path) => ({ takes: !path.startsWith("!"), filter: triggerFilter(path.replace(/^!/, "")) }));
  const { reached } = importClosure(runs, (file) => runs.includes(file) ? read(file) : undefined);
  return reached.filter((file) => !paths.findLast(({ filter }) => filter.test(file))?.takes).sort();
}
