import { triggerFilter, type Workflow } from "./shell-workflow-rules.ts";
import { importClosure, read } from "./source-scan.ts";

/**
 * Of the repository files `runs` and those each of them imports itself, the ones no `pull_request` path of `workflow`
 * matches: a pull request that changes only such a file does not start the workflow.
 */
export function outsidePaths(workflow: Workflow, runs: readonly string[]): string[] {
  const paths = (workflow.on["pull_request"] as { paths: string[] }).paths.map(triggerFilter);
  const { reached } = importClosure(runs, (file) => runs.includes(file) ? read(file) : undefined);
  return reached.filter((file) => !paths.some((path) => path.test(file))).sort();
}
