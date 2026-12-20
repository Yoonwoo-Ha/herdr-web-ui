import { expect, it } from "bun:test";
import type * as Wire from "./protocol.ts";
import { DEFAULT_PORT, STREAM_COOKIE_PREFIX } from "./protocol.ts";

// These recorded public types must remain importable through protocol.ts. A missing name fails at its
// reference, and a re-export reduced to never fails the tuple check. New exports need no entry.
type Recorded = [
  Wire.AccessRefusal, Wire.AccessVia, Wire.AccountLimits, Wire.AccountMoveAborted, Wire.AccountMoveAnswer,
  Wire.AccountMoveRequest, Wire.AccountMoveStatus, Wire.AccountPairing, Wire.AccountPairingEnd,
  Wire.AccountPairingLink, Wire.AccountPairingState, Wire.AccountPairingTurnedAway, Wire.AgentInfo,
  Wire.AgentIntegration, Wire.AgentKind, Wire.AgentRenameRequest, Wire.AgentSessionInfo, Wire.AgentStatus,
  Wire.ApiError, Wire.BindScope, Wire.BridgeHealth, Wire.BridgeIdentity, Wire.CLIProxyLogin,
  Wire.CLIProxyLoginStatus, Wire.CLIProxyProvider, Wire.CLIProxyStatus, Wire.CardText, Wire.ClaudeArtifact,
  Wire.ClientConnectionEvent, Wire.ClientConnectionEventKind, Wire.ClientConnectionTrace, Wire.ClientMessage,
  Wire.ClientRole, Wire.CommandForm, Wire.CommandOutcome, Wire.ConversationMetadata, Wire.ConversationPart,
  Wire.ConversationResponse, Wire.ConversationSearchMatch, Wire.ConversationSearchResponse,
  Wire.ConversationTurn, Wire.CoreStatusTime, Wire.CreateDirectoryRequest, Wire.CreateTabRequest,
  Wire.CreateWorkspaceRequest, Wire.CreateWorktreeRequest, Wire.DeviceConnection, Wire.DeviceKind,
  Wire.DevicePairToken, Wire.DevicePairedEvent, Wire.DevicePairedSeenEvent, Wire.DeviceRemovedEvent,
  Wire.DeviceRole, Wire.DeviceRoute, Wire.DevicesRevokedAll, Wire.DirectExposure, Wire.DirectFirewall,
  Wire.DirectoryCreated, Wire.DirectoryListing, Wire.FileInfo, Wire.FileKind, Wire.FocusPaneRequest,
  Wire.GoalWaitSources, Wire.HealthAuth, Wire.HerdrPane, Wire.HerdrTab, Wire.HerdrUiConfig,
  Wire.HerdrWorkspace, Wire.HerdrWorkspaceWorktree, Wire.IntegrationsResponse, Wire.InteractivePrompt,
  Wire.InteractivePromptAnswer, Wire.InteractivePromptOption, Wire.InteractivePromptStep, Wire.LanExposure,
  Wire.LogoutWarning, Wire.Machine, Wire.MachineEvent, Wire.MachineEventsFallback, Wire.MachineRoster,
  Wire.MarkdownDocument, Wire.MissingCommand, Wire.MovePaneRequest, Wire.MoveTabRequest,
  Wire.MoveTabToWorkspaceRequest, Wire.ObservedIngress, Wire.OmoActivity, Wire.OmoRun, Wire.OmoRunNode,
  Wire.OmoTask, Wire.OmoTaskResult, Wire.OmpBtwExchange, Wire.OmpBtwHistory, Wire.OmpBtwTopic,
  Wire.OpenWorktreeRequest, Wire.PairedDevice, Wire.PairingCode, Wire.PaneBackgroundAgentDetail,
  Wire.PaneContext, Wire.PaneDirection, Wire.PaneDocuments, Wire.PaneFindMatch, Wire.PaneFindRequest,
  Wire.PaneFindResponse, Wire.PaneInfo, Wire.PaneLayoutPane, Wire.PaneLayoutRect, Wire.PaneLayoutSnapshot,
  Wire.PaneMoved, Wire.PanePlan, Wire.PanePromptResponse, Wire.PaneReadResult, Wire.PaneResized,
  Wire.PaneScrollInfo, Wire.PaneSplit, Wire.PaneSummaries, Wire.PaneSummary, Wire.PaneSwapped,
  Wire.PaneTarget, Wire.PaneZoomed, Wire.PcLinks, Wire.PeerUsageMatch, Wire.PeerUsageObservation,
  Wire.PeerUsageOffer, Wire.PeerUsageSyncRequest, Wire.PeerUsageSyncResponse, Wire.PeerUsageWindow,
  Wire.PendingMessage, Wire.PendingRemoval, Wire.PlanStep, Wire.PlanSummary, Wire.PluginAction,
  Wire.PluginActionContext, Wire.PluginActionRequest, Wire.PluginActionResult, Wire.PluginActions,
  Wire.PluginActionsResponse, Wire.PortalAuth, Wire.PortalAuthMethod, Wire.PortalInvite, Wire.PortalLogin,
  Wire.PortalSignIn, Wire.PortalStatus, Wire.ProjectFavicon, Wire.PromptAnswer, Wire.ProviderUsage,
  Wire.PushAction, Wire.PushDeliveryFailure, Wire.PushKey, Wire.PushPayload, Wire.PushSubscriptionStatus,
  Wire.ReadFormat, Wire.ReadSource, Wire.RelayErrorCode, Wire.RelayStatus, Wire.RemoteAccess,
  Wire.RemoveWorktreeRequest, Wire.RepoBranch, Wire.RepoBranchComparison, Wire.RepoBranches, Wire.RepoCommit,
  Wire.RepoCommitDetail, Wire.RepoDiffFile, Wire.RepoDiffFileList, Wire.RepoDiffFilePatch, Wire.RepoDiffRefs,
  Wire.RepoDiffRepository, Wire.RepoDiffScope, Wire.RepoDiffStatus, Wire.RepoLog, Wire.RepoPerson,
  Wire.ResizePaneRequest, Wire.SecuritySummary, Wire.ServerFeature, Wire.ServerMessage,
  Wire.SessionHistoryAgent, Wire.SessionHistoryResponse, Wire.SessionHistoryRow, Wire.SessionResumeRequest,
  Wire.SessionResumeResponse, Wire.SessionResumeSource, Wire.SessionSnapshot, Wire.SetSplitRatioRequest,
  Wire.SetupAction, Wire.SetupJob, Wire.SetupRequest, Wire.SideQuestionAnswer, Wire.SideQuestionRequest,
  Wire.SkillActivity, Wire.SlashCommand, Wire.SplitPaneDirection, Wire.SplitPaneRequest, Wire.StatuslineState,
  Wire.SwapPaneRequest, Wire.TabCreated, Wire.TabInfo, Wire.TabMoved, Wire.TabMovedToWorkspace,
  Wire.TailscaleAccess, Wire.UpdateInstallRequest, Wire.UsageCredits, Wire.UsageFailure, Wire.UsageProblem,
  Wire.UsageProviderId, Wire.UsageRecorded, Wire.UsageRecorder, Wire.UsageReport, Wire.UsageResets,
  Wire.UsageWindow, Wire.WorkspaceCreated, Wire.WorkspaceInfo, Wire.WorkspaceMoved, Wire.WorktreeEntry,
  Wire.WorktreeInventory, Wire.WorktreeInventoryEntry, Wire.WorktreeListing, Wire.WorktreeOpened,
  Wire.WorktreeRemoved, Wire.ZoomPaneRequest, typeof DEFAULT_PORT, typeof STREAM_COOKIE_PREFIX,
];
type NeverEntries<T extends unknown[]> = { [K in keyof T]: [T[K]] extends [never] ? K : never }[number];
type RequireNone<T extends never> = T;
export type RecordedTypesAreUsable = RequireNone<NeverEntries<Recorded>>;

it("keeps the values of the wire constants", () => {
  expect({ DEFAULT_PORT, STREAM_COOKIE_PREFIX }).toEqual({ DEFAULT_PORT: 7317, STREAM_COOKIE_PREFIX: "ovis_stream_" });
});
