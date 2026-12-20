import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ApiError } from "@ovis/sdk/host";

import { offersChange, type ModelChange, type PaneModelSelection, type PaneModelState } from "../../../../packages/protocol/pane-model.ts";
import type { ConversationMetadata } from "../../../../packages/protocol/protocol.ts";
import { useT } from "./i18n.ts";
import { paneKey, paneScopesMoving, sessionNow } from "./liveSessions.ts";
import { useMachineApi, useMachineId } from "./machineContext.tsx";
import { confirmedSelection, shownSelection, type ModelPart } from "./paneModel.ts";
import { userErrorMessage } from "./userError.ts";

export type ModelTrouble = { kind: "terminal" | "unread"; reason: string };
type Phase = { kind: "idle" } | { kind: "changing"; of: ModelPart } | { kind: "failed"; reason: string };

interface PendingChange {
  binding: string | undefined;
  timer: number;
  late: boolean;
  reportChanged: boolean;
}

interface View {
  state: PaneModelState | null;
  trouble: ModelTrouble | null;
  phase: Phase;
  confirmed: PaneModelSelection | null;
}

const EMPTY: View = { state: null, trouble: null, phase: { kind: "idle" }, confirmed: null };
export const CHANGE_DEADLINE_MS = 15_000;

function reason(error: unknown): string {
  const { message, detail } = userErrorMessage(error);
  return detail ?? message;
}

function readTrouble(error: unknown): ModelTrouble | null {
  if (error instanceof ApiError) {
    if (error.code === "no_model_control") return null;
    if (error.code === "model_in_terminal") return { kind: "terminal", reason: error.detail };
  }
  return { kind: "unread", reason: reason(error) };
}

/**
 * Read and change the running agent only. A GET is disposable. A POST may have reached the agent,
 * so its deadline only stops the spinner. Its late reply counts until a newer pick or session supersedes it.
 */
export function usePaneModel(paneId: string, agent: string | null, metadata: ConversationMetadata | null | undefined,
  enabled: boolean, status: string | null | undefined, target: string | null = null) {
  const machine = useMachineId();
  const key = paneKey(paneId, machine);
  const session = sessionNow(key);
  const scope = JSON.stringify([machine, paneId, session, agent, target, enabled]);
  const { fetchPaneModel, changePaneModel } = useMachineApi();
  const t = useT();
  const [view, setView] = useState(EMPTY);
  const { state, phase, trouble, confirmed } = view;
  const model = metadata?.model ?? null;
  const effort = metadata?.reasoning_effort ?? null;
  const [refresh, setRefresh] = useState(0);
  const readAgain = useCallback(() => setRefresh((n) => n + 1), []);
  const settle = useCallback(() => setView((v) => v.phase.kind === "failed" ? { ...v, phase: { kind: "idle" } } : v), []);
  const opener = useRef<((part: ModelPart) => boolean) | null>(null);
  const reading = useRef<AbortController | null>(null);
  const writing = useRef<PendingChange | null>(null);
  const active = useRef(scope);

  const forgetWrite = useCallback(() => {
    if (writing.current) window.clearTimeout(writing.current.timer);
    writing.current = null;
  }, []);

  useLayoutEffect(() => {
    active.current = scope;
    setView(EMPTY);
    return () => {
      active.current = "";
      reading.current?.abort();
      forgetWrite();
    };
  }, [scope, forgetWrite]);

  useLayoutEffect(() => {
    if (writing.current) writing.current.reportChanged = true;
    setView((v) => v.confirmed ? { ...v, confirmed: null } : v);
  }, [model, effort]);

  useEffect(() => {
    if (!enabled || paneScopesMoving(machine)) return;
    const controller = new AbortController();
    reading.current = controller;
    fetchPaneModel(paneId, controller.signal).then(
      (next) => {
        if (controller.signal.aborted) return;
        if (writing.current && writing.current.binding !== next.binding) forgetWrite();
        setView((v) => v.state?.binding === next.binding
          ? { ...v, state: next, trouble: null }
          : { ...EMPTY, state: next });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        const failure = readTrouble(error);
        if (failure?.kind === "unread") {
          // A transient failure cannot revoke a previously successful read.
          setView((v) => v.state ? v : { ...v, trouble: failure });
        } else {
          forgetWrite();
          setView({ ...EMPTY, trouble: failure });
        }
      },
    );
    return () => controller.abort();
  }, [fetchPaneModel, machine, paneId, scope, enabled, model, effort, status, refresh, forgetWrite]);

  const change = async (wanted: ModelChange): Promise<void> => {
    if (!enabled || !state || active.current !== scope) return;
    if (paneScopesMoving(machine) || sessionNow(key) !== session) {
      setView(EMPTY);
      return;
    }
    if ((writing.current && !writing.current.late) || !offersChange(state, wanted)) return;
    // Invalidate reads both before sending and when the answer lands. A status refresh can happen in between.
    reading.current?.abort();
    setView((v) => ({ ...v, phase: { kind: "changing", of: "model" in wanted ? "model" : "effort" } }));
    const request: PendingChange = { binding: state.binding, late: false, reportChanged: false, timer: 0 };
    request.timer = window.setTimeout(() => {
      if (writing.current !== request) return;
      request.late = true;
      setView((v) => ({ ...v, phase: { kind: "failed", reason: t("The agent did not answer in time. Check its terminal.") } }));
      readAgain();
    }, CHANGE_DEADLINE_MS);
    writing.current = request;
    try {
      const { binding } = state;
      const after = await changePaneModel({ pane_id: paneId, ...wanted, ...(binding !== undefined && { binding }) });
      if (writing.current !== request) return;
      reading.current?.abort();
      setView((v) => ({
        state: after, trouble: null,
        confirmed: request.reportChanged ? null : confirmedSelection(after, wanted, v.confirmed),
        phase: after.applied ? { kind: "idle" } : { kind: "failed", reason: "" },
      }));
    } catch (error) {
      if (writing.current !== request) return;
      setView((v) => ({ ...v, phase: { kind: "failed", reason: reason(error) } }));
      readAgain();
    } finally {
      if (writing.current === request) forgetWrite();
    }
  };

  const shown = shownSelection(state, { model, effort }, confirmed);
  return { agent, state, trouble, phase, shown, change, settle, readAgain, opener };
}
