import { useCallback, useEffect, useRef, useState } from "react";
import type { JsonObject, PresetCeiling } from "../../../../../packages/fap-link/link.ts";
import { backgroundRequests } from "../../../../../packages/protocol/native-task.ts";
import { t } from "../i18n.ts";
import { getTransport, type Transport } from "../transport.ts";
import {
  LinkUnavailableError,
  createAgentsApi,
  type AgentsApi,
  type FapLink,
  type LinkUnavailable,
  type OvisClient,
} from "./link.ts";
import { transportLinkSupport, type LinkSupportHandle } from "./support.ts";
import type { FapConnectionStatus } from "./useFapThread.ts";

export interface FapThreadSummary {
  readonly id: string;
  readonly title: string;
  readonly parentThread?: string | undefined;
  readonly harness?: string | undefined;
  readonly status?: string | undefined;
  readonly cwd?: string | undefined;
  readonly model?: string | undefined;
  readonly updatedAt?: string | undefined;
}

export interface FapLaunchSurface {
  /** A legacy host may advertise only a harness. In that case there is no surface to send. */
  readonly id?: string | undefined;
  readonly label: string;
  readonly presets: readonly PresetCeiling[];
}

export interface FapLaunchCatalog {
  /** An existing thread may still query its harness even when this PC cannot start another. */
  readonly recognized: readonly string[];
  readonly choices: readonly { readonly id: string; readonly surfaces: readonly FapLaunchSurface[] }[];
  readonly unavailable: readonly { readonly id: string; readonly reason: string }[];
}

interface CreatedThread {
  readonly threadId: string;
  readonly harness: string;
  readonly title?: string | undefined;
}

export interface CreateFapThreadInput {
  readonly surface?: string | undefined;
  readonly permission?: PresetCeiling | undefined;
  readonly confirmFullAccess?: boolean | undefined;
  readonly harness?: string | undefined;
  readonly cwd?: string | undefined;
  readonly name?: string | undefined;
}

export interface UseFapThreadsOptions {
  readonly bootId: string;
  readonly harness?: string | undefined;
  readonly cwd?: string | undefined;
  /** Whether this PC's terminal socket is up, asked when the link needs it (a probe), never sampled earlier. */
  readonly terminalConnected?: (() => boolean) | undefined;
  readonly transport?: Transport | undefined;
  readonly support?: LinkSupportHandle | undefined;
  readonly client?: OvisClient | undefined;
}

export interface UseFapThreadsResult {
  readonly connectionStatus: FapConnectionStatus;
  readonly unavailable?: LinkUnavailable | undefined;
  readonly readOnly: boolean;
  readonly threads: readonly FapThreadSummary[];
  readonly harnesses: readonly string[];
  readonly catalog: FapLaunchCatalog;
  readonly canCreate: boolean;
  readonly loading: boolean;
  readonly creating: boolean;
  readonly error?: string | undefined;
  readonly refresh: () => Promise<void>;
  readonly createThread: (
    input?: CreateFapThreadInput,
  ) => Promise<CreatedThread | undefined>;
  readonly clearError: () => void;
  readonly retry: () => void;
}


function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function parseFapThreadList(result: JsonObject): FapThreadSummary[] {
  const rawList = result["threads"] ?? result["items"] ?? result["data"];
  if (!Array.isArray(rawList)) return [];
  const out: FapThreadSummary[] = [];
  const seen = new Set<string>();

  for (const item of rawList) {
    if (typeof item === "string") {
      const id = nonEmptyString(item);
      if (id === undefined || seen.has(id)) continue;
      seen.add(id);
      out.push({ id, title: id });
      continue;
    }
    if (!isRecord(item)) continue;
    const id = nonEmptyString(item["thread"]) ?? nonEmptyString(item["thread_id"]) ?? nonEmptyString(item["id"]);
    if (id === undefined || seen.has(id)) continue;
    seen.add(id);
    const title =
      nonEmptyString(item["name"]) ??
      nonEmptyString(item["title"]) ??
      nonEmptyString(item["label"]) ??
      id;
    const harness = nonEmptyString(item["harness"]) ?? nonEmptyString(item["agent"]);
    const status = nonEmptyString(item["status"]) ?? nonEmptyString(item["state"]);
    const cwd = nonEmptyString(item["cwd"]) ?? nonEmptyString(item["dir"]) ?? nonEmptyString(item["workspace"]);
    const model = nonEmptyString(item["model"]);
    const updatedAt =
      nonEmptyString(item["updated_at"]) ??
      nonEmptyString(item["at"]) ??
      nonEmptyString(item["created_at"]);
    out.push({ id, title, harness, status, cwd, model, updatedAt, parentThread: nonEmptyString(item["parent_thread"]) });
  }

  return out;
}

const PRESETS: readonly PresetCeiling[] = ["read-only", "accept-edits", "auto", "full-access"];
const EMPTY_CATALOG: FapLaunchCatalog = { recognized: [], choices: [], unavailable: [] };

/** An advertised surface is usable only within the PC's ceiling. A missing preset must never
 * reach thread_create: providers may interpret the omission as consent to full access. */
export function parseFapLaunchCatalog(result: JsonObject, ceiling: PresetCeiling): FapLaunchCatalog {
  const raw = result["harnesses"] ?? result["items"] ?? result["data"];
  if (!Array.isArray(raw)) return EMPTY_CATALOG;
  const allowed = PRESETS.slice(0, PRESETS.indexOf(ceiling) + 1);
  const choices: { id: string; surfaces: FapLaunchSurface[] }[] = [];
  const unavailable: { id: string; reason: string }[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const row = typeof item === "string" ? { id: item } : item;
    if (!isRecord(row)) continue;
    const id = nonEmptyString(row["id"]) ?? nonEmptyString(row["harness"]) ?? nonEmptyString(row["name"]);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const listed = row["surfaces"];
    const surfaces: FapLaunchSurface[] = [];
    const options = listed === undefined ? [row] : Array.isArray(listed) ? listed : [];
    for (const option of options) {
      if (!isRecord(option)) continue;
      const surface = listed === undefined ? undefined : nonEmptyString(option["id"]);
      if (listed !== undefined && !surface) continue;
      const key = surface ? id + " / " + surface : id;
      const capabilities = option["capabilities"];
      // Names from older links are usable only with an explicit read-only request.
      const legacy = listed === undefined && capabilities === undefined && row["available"] === undefined;
      if (!legacy && (row["available"] !== true || option["available"] !== true)) {
        const reason = nonEmptyString(option["reason"]) ?? nonEmptyString(row["reason"]) ?? t("Unavailable");
        unavailable.push({ id: key, reason: reason.replaceAll("_", " ") });
        continue;
      }
      const offered: unknown = legacy ? ["read-only"] : isRecord(capabilities) ? capabilities["presets"] : undefined;
      // Only the explicitly advertised native surface leaves approvals in the agent's TUI.
      // Its ceiling acknowledgement cannot stand in for a more restrictive preset.
      const interactive = surface === "terminal-interactive";
      const presets = allowed.filter(preset => Array.isArray(offered) && offered.includes(preset)
        && interactive === (isRecord(capabilities) && capabilities["interactive_terminal"] === true)
        && (!interactive || preset === "full-access"));
      if (!presets.length) {
        unavailable.push({ id: key, reason: t("No supported permission level on this PC") });
        continue;
      }
      if (!surfaces.some(other => other.id === surface)) {
        surfaces.push({ id: surface, label: nonEmptyString(option["label"]) ?? surface ?? "Host default", presets });
      }
    }
    if (surfaces.length) choices.push({ id, surfaces });
    else if (options.length === 0) unavailable.push({ id, reason: t("No available execution method") });
  }
  return { recognized: [...seen], choices, unavailable };
}

export function parseOfferedHarnesses(result: JsonObject): readonly string[] {
  return parseFapLaunchCatalog(result, "full-access").recognized;
}

export function parseFapHarnessList(result: JsonObject): string[] {
  return parseFapLaunchCatalog(result, "full-access").choices.map(choice => choice.id);
}

const connectedAlways = (): boolean => true;

/**
 * React hook for discovering and creating local FAP agent threads via `transportLinkSupport`.
 * Used when `FapThreadView` is opened without a specific `threadId` (e.g., `?fap=1`).
 */
export function useFapThreads(options: UseFapThreadsOptions): UseFapThreadsResult {
  const {
    bootId,
    harness: preferredHarness,
    terminalConnected = connectedAlways,
    transport,
    support,
    client,
  } = options;

  const [connectionStatus, setConnectionStatus] = useState<FapConnectionStatus>("connecting");
  const [unavailable, setUnavailable] = useState<LinkUnavailable | undefined>(undefined);
  const [readOnly, setReadOnly] = useState(false);
  const [threads, setThreads] = useState<readonly FapThreadSummary[]>([]);
  const [catalog, setCatalog] = useState<FapLaunchCatalog>(EMPTY_CATALOG);
  const [canCreate, setCanCreate] = useState(false);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [attempt, setAttempt] = useState(0);

  // The caller may share client.agents across retries. Each successful setup gets a fresh identity.
  const setupRef = useRef<{ api: AgentsApi } | undefined>(undefined);
  const offeredOpsRef = useRef<readonly string[]>([]);
  const catalogRef = useRef<FapLaunchCatalog>(EMPTY_CATALOG);
  const refreshCatalogRef = useRef<(() => Promise<void>) | undefined>(undefined);
  const loadingRef = useRef(true);
  const creatingRef = useRef(false);
  const activeSupportRef = useRef<LinkSupportHandle | undefined>(undefined);
  const readOnlyRef = useRef(true);
  const terminalConnectedRef = useRef(terminalConnected);
  terminalConnectedRef.current = terminalConnected;

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    let ownedLink: FapLink | undefined;

    setupRef.current = undefined;
    offeredOpsRef.current = [];
    // each connection offers its own harnesses: none carried from a previous host or attempt
    catalogRef.current = EMPTY_CATALOG;
    refreshCatalogRef.current = undefined;
    loadingRef.current = true;
    creatingRef.current = false;
    setCreating(false);
    setThreads([]);
    setCatalog(EMPTY_CATALOG);
    setCanCreate(false);
    readOnlyRef.current = true;
    setConnectionStatus("connecting");
    setUnavailable(undefined);
    setReadOnly(false);
    setLoading(true);
    setError(undefined);

    const activeTransport = transport ?? getTransport();
    const activeSupport =
      support ??
      transportLinkSupport(
        activeTransport,
        () => terminalConnectedRef.current(),
      );
    activeSupportRef.current = activeSupport;

    void (async () => {
      let agentsApi: AgentsApi;
      let activeLink: FapLink;
      let offeredOps: readonly string[] = [];
      let isReadOnly = true;
      let ceiling: PresetCeiling;

      if (client !== undefined) {
        const link = client.fapLink();
        activeLink = link;
        try {
          const hello = await link.hello(controller.signal);
          if (cancelled || controller.signal.aborted) return;
          isReadOnly = hello.access !== "operate";
          readOnlyRef.current = isReadOnly;
          setReadOnly(isReadOnly);
          offeredOps = hello.ops;
          ceiling = hello.preset_ceiling;
        } catch (err) {
          if (cancelled || controller.signal.aborted) return;
          setUnavailable(err instanceof LinkUnavailableError ? err.why : { reason: "lost" });
          setConnectionStatus("unavailable");
          setLoading(false);
          setError(err instanceof Error ? err.message : "Failed to connect.");
          return;
        }
        agentsApi = client.agents;
      } else {
        let result: Awaited<ReturnType<LinkSupportHandle["connect"]>>;
        try {
          result = await activeSupport.connect(bootId, {
            signal: controller.signal,
          });
        } catch (err) {
          if (cancelled || controller.signal.aborted) return;
          setUnavailable(err instanceof LinkUnavailableError ? err.why : { reason: "lost" });
          setConnectionStatus("unavailable");
          setLoading(false);
          return;
        }
        if (cancelled || controller.signal.aborted) {
          if ("link" in result) void result.link.close();
          return;
        }
        if ("unavailable" in result) {
          setUnavailable(result.unavailable);
          setConnectionStatus("unavailable");
          setLoading(false);
          return;
        }
        ownedLink = result.link;
        activeLink = result.link;
        try {
          const hello = await result.link.hello(controller.signal);
          if (cancelled || controller.signal.aborted) {
            void result.link.close();
            return;
          }
          isReadOnly = hello.access !== "operate";
          readOnlyRef.current = isReadOnly;
          setReadOnly(isReadOnly);
          offeredOps = hello.ops;
          ceiling = hello.preset_ceiling;
        } catch (err) {
          if (cancelled || controller.signal.aborted) {
            void result.link.close();
            return;
          }
          setUnavailable(err instanceof LinkUnavailableError ? err.why : { reason: "lost" });
          setConnectionStatus("unavailable");
          setLoading(false);
          void result.link.close();
          return;
        }
        agentsApi = createAgentsApi(() => result.link);
      }

      if (cancelled || controller.signal.aborted) return;
      const setup = { api: agentsApi };
      setupRef.current = setup;
      offeredOpsRef.current = offeredOps;
      setCanCreate(!isReadOnly && offeredOps.includes("thread_create"));
      setConnectionStatus("connected");

      void activeLink.ended.then((why) => {
        if (cancelled || controller.signal.aborted) return;
        setupRef.current = undefined;
        setCanCreate(false);
        setUnavailable(why);
        setConnectionStatus("unavailable");
        setLoading(false);
      });

      const tasks: Promise<void>[] = [];

      if (offeredOps.length === 0 || offeredOps.includes("thread_list")) {
        tasks.push(
          agentsApi
            .list(isReadOnly ? { signal: controller.signal } : { all_scope: true, signal: controller.signal })
            .then((listResult) => {
              if (cancelled || controller.signal.aborted) return;
              setThreads(parseFapThreadList(listResult));
            })
            .catch((err) => {
              if (cancelled || controller.signal.aborted) return;
              setError(err instanceof Error && err.message.length > 0 ? err.message : "Failed to list threads.");
            }),
        );
      }

      if (offeredOps.includes("harnesses")) {
        const discover = async (refresh = false) => {
          try {
            const result = await agentsApi.harnesses({ signal: controller.signal, ...(refresh && { refresh: true }) });
            if (cancelled || setupRef.current !== setup) return;
            catalogRef.current = parseFapLaunchCatalog(result, ceiling);
            setCatalog(catalogRef.current);
          } catch {
            if (cancelled || setupRef.current !== setup) return;
            catalogRef.current = EMPTY_CATALOG;
            setCatalog(EMPTY_CATALOG);
            setError(t("Could not check available agents on this PC. Refresh to try again."));
          }
        };
        if (!isReadOnly) refreshCatalogRef.current = () => discover(true);
        tasks.push(discover());
      }

      await Promise.all(tasks);
      if (!cancelled && !controller.signal.aborted) {
        loadingRef.current = false;
        setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
      setupRef.current = undefined;
      if (ownedLink !== undefined) {
        void ownedLink.close();
      }
    };
  }, [bootId, transport, support, client, attempt]);

  const refresh = useCallback(async (): Promise<void> => {
    const setup = setupRef.current;
    if (setup === undefined || loadingRef.current || creatingRef.current) return;
    loadingRef.current = true;
    setLoading(true);
    setError(undefined);
    try {
      const [result] = await Promise.allSettled([
        offeredOpsRef.current.includes("thread_list") ? setup.api.list(readOnlyRef.current ? {} : { all_scope: true }) : undefined,
        refreshCatalogRef.current?.(),
      ]);
      if (result.status === "rejected") throw result.reason;
      if (setup === setupRef.current && result.value) setThreads(parseFapThreadList(result.value));
    } catch (err) {
      if (setup === setupRef.current) setError(err instanceof Error && err.message.length > 0 ? err.message : "Failed to refresh threads.");
    } finally {
      if (setup === setupRef.current) {
        loadingRef.current = false;
        setLoading(false);
      }
    }
  }, []);

  const createThread = useCallback(
    async (input?: CreateFapThreadInput): Promise<CreatedThread | undefined> => {
      const setup = setupRef.current;
      if (setup === undefined || loadingRef.current || readOnlyRef.current || creatingRef.current || !offeredOpsRef.current.includes("thread_create")) return undefined;
      const harness = catalogRef.current.choices.find(row => row.id === (input?.harness ?? preferredHarness));
      const surface = harness?.surfaces.find(row => row.id === input?.surface);
      if (!harness || !surface) {
        setError(t("That agent or execution method is not offered on this PC."));
        return undefined;
      }
      const permission = input?.permission ?? surface.presets[0];
      if (!permission || !surface.presets.includes(permission)
        || (permission === "full-access" && !(input?.permission === "full-access" && input.confirmFullAccess))) {
        setError(t("Choose an available permission level and confirm full access if selected."));
        return undefined;
      }
      creatingRef.current = true;
      setCreating(true);
      setError(undefined);
      try {
        const cwdChoice = nonEmptyString(input?.cwd);
        const nameChoice = nonEmptyString(input?.name);
        const created = await setup.api.create({
          harness: harness.id, permission_preset: permission, requests: backgroundRequests(surface.id, permission), handover: "none", parent: "none",
          ...(surface.id !== undefined ? { surface: surface.id } : {}),
          ...(cwdChoice !== undefined ? { cwd: cwdChoice } : {}),
          ...(nameChoice !== undefined ? { name: nameChoice } : {}),
        });
        if (setup !== setupRef.current) return undefined;
        const details = created.result["thread"];
        const view = isRecord(details) ? details : created.result;
        return { threadId: created.thread.id, harness: nonEmptyString(view["harness"]) ?? harness.id,
          title: nonEmptyString(view["name"]) ?? nameChoice };
      } catch (err) {
        if (setup === setupRef.current) setError(err instanceof Error && err.message.length > 0 ? err.message : "Failed to create thread.");
        return undefined;
      } finally {
        if (setup === setupRef.current) {
          creatingRef.current = false;
          setCreating(false);
        }
      }
    },
    [preferredHarness],
  );

  const clearError = useCallback(() => {
    setError(undefined);
  }, []);

  const retry = useCallback(() => {
    activeSupportRef.current?.reset(bootId);
    setAttempt((current) => current + 1);
  }, [bootId]);

  return {
    connectionStatus,
    unavailable,
    readOnly,
    threads,
    catalog,
    canCreate: canCreate && !loading,
    harnesses: catalog.recognized,
    loading,
    creating,
    error,
    refresh,
    createThread,
    clearError,
    retry,
  };
}
