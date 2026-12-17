/**
 * local patch 26: a conversation hc does not bring back by itself after a restart (Codex `--yolo`, Agy
 * `--dangerously-skip-permissions`), as GET /api/resume-candidates lists it for a person to resume or discard. Ids,
 * paths and flags only: never a token or an environment.
 */
export interface ResumeCandidateView {
  id: string;
  agent: "codex" | "agy";
  conversation: string;
  title: string | null;
  cwd: string;
  /** run with a CODEX_HOME of its own (`codex --team`), carried into the resume */
  team: boolean;
  home: string | null;
  /** what it ran with: Codex `--yolo`, Agy `--dangerously-skip-permissions`, or its own approvals (a team Codex Ovis may not resume by itself) */
  permission: "yolo" | "skip-permissions" | "default";
  /** the command a resume runs, store first */
  command: string[];
  pane_id: string;
  state: "running" | "restorable";
  /** kept too long ago: it can only be discarded */
  stale: boolean;
  /** what changed since it ran; a resume needs the person to confirm each */
  changed: ("executable" | "config")[];
  missing: ("cwd" | "conversation")[];
  recorded_ms: number;
  seen_ms: number;
  /** local patch 26B: what Ovis did with it by itself after this boot's reboot: started, or held for a person (code: why) */
  auto: { outcome: "starting" | "started" | "held"; code: string | null } | null;
}
