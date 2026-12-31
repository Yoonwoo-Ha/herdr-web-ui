import type { Pc } from "../../../packages/wire/v1.ts";
import { NEXT_READ_KEYS, projectNextSettings, SHARED_PREFERENCE_KEYS, type PreferencesConflictBody, type SavedBy, type SharedPreferenceKey } from "../../../packages/wire/preferences.ts";
import type { AgentCatalogResponse as NextCatalog, AgentModelsResponse as NextModels, AgentPermission as NextPermission, AgentSkillsChange as NextSkillsChange, AgentSkillsResponse as NextSkills, ClaudeLaunchMode as NextClaudeMode, CodexLaunchMode as NextCodexMode, HerdrCoreFacts as NextCoreFacts, HerdrRuntimeFacts as NextRuntimeFacts, IntegrationsResponse as NextIntegrations, StatuslineState as NextStatusline } from "../../../packages/wire/settings-agents.ts";
import type { AgentCatalogResponse } from "../../../packages/protocol/agent-catalog.ts";
import type { AgentModels } from "../../../packages/protocol/agent-models.ts";
import type { AgentSkillsChange, AgentSkillsResponse } from "../../../packages/protocol/agent-skills.ts";
import type { IntegrationsResponse } from "../../../packages/protocol/integrations.ts";
import type * as NextMove from "../../../packages/wire/runtime-move.ts";
import type * as Move from "../../../packages/protocol/runtime-move.ts";
import type { AgentPermission, ClaudeLaunchMode, CodexLaunchMode } from "../../../packages/protocol/launch-rules.ts";
import type { HerdrCoreFacts, HerdrRuntimeFacts } from "../../../packages/protocol/machines.ts";
import type { PreferencesConflict, PreferencesPut, SharedPreferences, SharedSettingKey } from "../../../packages/protocol/preferences.ts";
import type { StatuslineInstallState } from "../agents/claude/statusline-install.ts";

type Exact<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;
type Assign<From, To> = [From] extends [To] ? true : never;
/** Compile-time lock keeping packages/wire/* in sync with packages/protocol/* and host handlers. */
export const NEXT_PREFERENCES_CONTRACT: {
  readonly keysExact: Exact<SharedPreferenceKey, SharedSettingKey>;
  readonly conflictCodeExact: Exact<PreferencesConflictBody["error"]["code"], PreferencesConflict["error"]["code"]>;
  readonly savedByExact: Exact<SavedBy, NonNullable<PreferencesPut["by"]>>;
  readonly claudeModeExact: Exact<NextClaudeMode, ClaudeLaunchMode>;
  readonly codexModeExact: Exact<NextCodexMode, CodexLaunchMode>;
  readonly agentPermissionExact: Exact<NextPermission, AgentPermission>;
  readonly catalogAssignable: Assign<AgentCatalogResponse, NextCatalog>;
  readonly integrationsExact: Exact<NextIntegrations, IntegrationsResponse>;
  readonly skillsExact: Exact<NextSkills, AgentSkillsResponse>;
  readonly skillsChangeExact: Exact<NextSkillsChange, AgentSkillsChange>;
  readonly modelsAssignable: Assign<AgentModels, NextModels>;
  readonly statuslineExact: Exact<NextStatusline, StatuslineInstallState>;
  readonly coreFactsExact: Exact<NextCoreFacts, HerdrCoreFacts>;
  readonly runtimeFactsExact: Exact<NextRuntimeFacts, HerdrRuntimeFacts>;
  readonly moveAnswers: Assign<[Move.MovePlanResponse, Move.MoveStopAllOffer, Move.MoveEndPreviousOffer, Move.MoveEndPreviousResponse], [NextMove.MovePlanResponse, NextMove.MoveStopAllOffer, NextMove.MoveEndPreviousOffer, NextMove.MoveEndPreviousResponse]>;
  readonly moveAsks: Exact<[Move.MoveStartRequest, Move.MoveStopRequest, Move.MoveStopAllRequest, Move.MoveEndPreviousRequest, Move.MoveReopenRequest], [NextMove.MoveStartRequest, NextMove.MoveStopRequest, NextMove.MoveStopAllRequest, NextMove.MoveEndPreviousRequest, NextMove.MoveReopenRequest]>;
  readonly readKeys: readonly SharedSettingKey[];
  readonly allKeys: readonly SharedSettingKey[];
} = {
  keysExact: true, conflictCodeExact: true, savedByExact: true, claudeModeExact: true, codexModeExact: true, agentPermissionExact: true,
  catalogAssignable: true, integrationsExact: true, skillsExact: true, skillsChangeExact: true, modelsAssignable: true,
  statuslineExact: true, coreFactsExact: true, runtimeFactsExact: true, moveAnswers: true, moveAsks: true,
  readKeys: NEXT_READ_KEYS, allKeys: SHARED_PREFERENCE_KEYS,
};

/** Those that somebody chose, on whichever device. A choice from before there was one theme for light and one for dark is both, as in today's client. Of the themes somebody brought along only which of them is chosen: their colours are worked out by today's client. */
export const nextSettings = (chosen: SharedPreferences["settings"]): NonNullable<Pc["settings"]> => projectNextSettings(chosen);
