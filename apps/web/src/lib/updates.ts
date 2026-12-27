import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { InstalledNotes, UpdateNotes, UpdateRequest, UpdateStatus } from "../../../../packages/protocol/update.ts";
import { ApiError } from "@ovis/sdk/host";
import { fetchInstalledNotes, fetchUpdateNotes, fetchUpdateStatus, requestUpdate } from "./api.ts";
import { forgetReloadsTo, installedUpdate, notesOffer, notesRetryDelay, notesUnboundDelay, offeredNotes, reloadedPairs, reloadPair, reloadReason, rememberReload } from "./updateNotes.ts";
import { usePageVisible } from "./visibility.ts";
import { useServerStatus } from "./useServerStatus.ts";
import { lazyChunkFailed, onLazyChunkFailure } from "./lazyChunk.ts";
import { appShell } from "../../../../next/bridge/lib/appShell.ts";
import { setPageBehind } from "./pageBehind.ts";
import { shellMode } from "../../../../next/bridge/lib/shellMode.ts";

declare const __APP_REVISION__: string | null;

export function useUpdates(enabled: boolean) {
  const delay = useMemo(() => (status: UpdateStatus | null) => status === null ? 2_000 : status.phase === "idle" && !status.available ? 30_000 : 2_000, []);
  const [answers, setAnswers] = useState(true);
  const onError = useCallback(() => { setAnswers(false); }, []);
  const onSuccess = useCallback(() => { setAnswers(true); }, []);
  const { status, setStatus, mounted, refresh } = useServerStatus({ read: fetchUpdateStatus, delay, enabled, onError, onSuccess });
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const visible = usePageVisible();
  useEffect(() => {
    if (!enabled) { setPending(false); setError(null); setErrorCode(null); }
  }, [enabled, visible]);
  const [chunkFailed, setChunkFailed] = useState(lazyChunkFailed);
  useEffect(() => {
    let asked = 0;
    const stop = onLazyChunkFailure(() => {
      setChunkFailed(true);
      if (!enabled || Date.now() - asked < 5000) return;
      asked = Date.now();
      refresh();
    });
    setChunkFailed(lazyChunkFailed());
    return stop;
  }, [enabled]);
  const [fetched, setFetched] = useState<UpdateNotes | null>(null);
  const offer = enabled ? notesOffer(status) : null;
  const revision = offer === null ? null : status?.latest_revision ?? null;
  const settled = useRef<string | null>(null);
  useEffect(() => {
    if (!enabled) { setFetched(null); settled.current = null; return; }
    if (!offer || !visible || settled.current === offer) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = (attempt: number) => {
      const again = (delay: number | null) => {
        if (delay === null) settled.current = offer;
        else timer = setTimeout(() => load(attempt + 1), delay);
      };
      fetchUpdateNotes().then((next) => {
        if (!live) return;
        if (next.revision !== revision) { again(notesUnboundDelay(attempt)); return; }
        settled.current = offer;
        setFetched(next);
      }, (error: unknown) => {
        if (live) again(notesRetryDelay(error, attempt));
      });
    };
    load(0);
    return () => { live = false; clearTimeout(timer); };
  }, [enabled, offer, revision, visible]);
  const notes = offeredNotes(status, fetched);

  const [brought, setBrought] = useState<InstalledNotes | null>(null);
  const running = enabled && status?.managed ? status.current_revision : null;
  const answered = useRef<string | null>(null);
  useEffect(() => {
    if (!enabled) { setBrought(null); answered.current = null; return; }
    if (!running || !visible || answered.current === running) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = (attempt: number) => {
      const again = (delay: number | null) => {
        if (delay === null) answered.current = running;
        else timer = setTimeout(() => load(attempt + 1), delay);
      };
      fetchInstalledNotes().then((next) => {
        if (!live) return;
        // an answer for another commit, or for none, is not this release's: a bridge that
        // restarted between the two requests, or one still run by the supervisor that installed
        // it, which hands over to the release's own within seconds. A supervisor older than the
        // question never names a commit, so the asking ends, after about a minute.
        if (next.revision !== running) { again(notesUnboundDelay(attempt)); return; }
        answered.current = running;
        setBrought(next);
      }, (error: unknown) => {
        if (live) again(notesRetryDelay(error, attempt));
      });
    };
    load(0);
    return () => { live = false; clearTimeout(timer); };
  }, [enabled, running, visible]);
  const installed = installedUpdate(status, brought);

  const request = useCallback(async (next: UpdateRequest) => {
    setPending(true); setError(null); setErrorCode(null);
    try {
      await requestUpdate(next);
      if (mounted.current) {
        setStatus(previous => previous ? { ...previous, phase: "checking", error: null } : previous);
        refresh();
      }
    } catch (err) {
      if (mounted.current) {
        setError(err instanceof Error ? err.message : String(err));
        setErrorCode(err instanceof ApiError ? err.code : null);
      }
    } finally { if (mounted.current) setPending(false); }
  }, []);
  const failure = updateFailure(errorCode, status);
  const busy = pending || status?.phase === "checking" || status?.phase === "building" || status?.phase === "restarting";
  const appRevision = typeof __APP_REVISION__ === "string" ? __APP_REVISION__ : null;
  const shellCopy = appShell() !== null || shellMode() === "relay";
  const reason = reloadReason(appRevision, status, busy, chunkFailed, shellCopy);
  // asked without `busy`: a check for the next release does not bring this page's files back. Not while the PC does not
  // answer: a reload would bring no page at all then, and the connection is what to look at
  const behind = answers && reloadReason(appRevision, status, false, chunkFailed, shellCopy) === "updated";
  useEffect(() => { setPageBehind(behind); return () => setPageBehind(false); }, [behind]);
  const pair = reloadPair(appRevision, status);
  // read once: this page is what the last reload brought up
  const [reloaded] = useState(() => {
    const storage = deviceStorage();
    try { return storage === null ? [] : reloadedPairs(storage); } catch (error) { console.warn("Ovis: the reloads this device asked for could not be read", error); return []; }
  });
  const current = appRevision !== null && status?.current_revision === appRevision ? appRevision : null;
  useEffect(() => {
    const storage = current === null ? null : deviceStorage();
    if (storage === null || current === null) return;
    try { forgetReloadsTo(storage, current); } catch (error) { console.warn("Ovis: a reload stays remembered, so its line may not come after an update made once more", error); }
  }, [current]);
  // only "updated" is remembered: a part that failed to load is asked again each time, as no revision says it is fixed
  const remembered = reason === "updated" && pair !== null && reloaded.includes(pair);
  const reload = remembered ? (chunkFailed ? "incomplete" : null) : reason;
  const reloadApp = useCallback(() => {
    const storage = deviceStorage();
    try { if (storage !== null && pair !== null && reload === "updated") rememberReload(storage, pair); } catch (error) { console.warn("Ovis: the reload was not remembered, so its line may come back", error); }
    window.location.reload();
  }, [pair, reload]);
  const needsReload = reload !== null;
  return { status, error, busy, needsReload, reload, reloadApp, notes, installed, request, failure, offered: offeredRevision(status) };
}

/** A page whose storage is blocked (a private window that refuses it) remembers no reload: its line may come back. */
function deviceStorage(): Storage | null {
  try { return window.localStorage; } catch { return null; }
}

/**
 * The revision an Update button may install: the offer's, where the server installs exactly the
 * revision it is sent. A server that cannot (`revision_bound_install` absent: an older supervisor
 * runs it) is sent no install at all, never one without a revision.
 */
export function offeredRevision(status: UpdateStatus | null): string | null {
  if (!status?.managed || !status.available || status.blocked_reason || !status.latest_revision) return null;
  return status.revision_bound_install === true ? status.latest_revision : null;
}

export function updateFailure(requestCode: string | null, status: UpdateStatus | null): "offer-changed" | "restart" | null {
  if (requestCode === "update_offer_changed" || (status?.phase === "error" && status.error_code === "update_offer_changed")) return "offer-changed";
  if (requestCode === "update_restart_required" && status?.revision_bound_install !== true) return "restart";
  if (status?.managed && status.available && !status.blocked_reason && status.latest_revision && status.revision_bound_install !== true) return "restart";
  return null;
}

export type UpdatesModel = ReturnType<typeof useUpdates>;
