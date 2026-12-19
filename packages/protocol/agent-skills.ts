/**
 * GET /api/agent-skills: the agent skills this Ovis ships (skills/<name>/SKILL.md) and each of their copies where
 * coding agents read a person's skills. POST /api/agent-skills with an AgentSkillsChange installs or removes them.
 */

/** `agents`: ~/.agents/skills (Codex, OpenCode, pi, Gemini CLI and others), plus Claude Code's and Antigravity's own skills folders. */
export type AgentSkillPlace = "agents" | "claude" | "agy";

export type AgentSkillCopy =
  /** Ovis's own copy, stamped with the version that wrote it (null: the unstamped text this version ships) */
  | { place: AgentSkillPlace; path: string; state: "installed"; version: string | null }
  | { place: AgentSkillPlace; path: string; state: "missing"; version: null }
  /** edited, linked or written there by the person, or reached through a link out of the home: Ovis never changes or removes it */
  | { place: AgentSkillPlace; path: string; state: "customized"; version: null };

export interface AgentSkill {
  name: string;
  copies: AgentSkillCopy[];
}

export interface AgentSkillsResponse {
  /** the version this Ovis stamps into every copy it writes */
  app_version: string;
  /** the person removed the skills, in any Ovis of this PC: a start or an update installs none until they install them again */
  removed: boolean;
  /** an Ovis copy is older than this version, so an install updates it (a copy a later Ovis wrote is not) */
  outdated: boolean;
  skills: AgentSkill[];
}

export interface AgentSkillsChange {
  action: "install" | "remove";
}
