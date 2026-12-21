import { useCallback, useMemo, useState } from "react";
import type { PortalAuth, PortalStatus } from "../../../../packages/protocol/protocol.ts";
import { fetchPortal, requestPortal } from "./api.ts";
import { useServerStatus } from "./useServerStatus.ts";

const SETTLING: ReadonlySet<PortalStatus["phase"]> = new Set(["starting", "recovering", "stopping"]);

export function usePortal() {
  const delay = useMemo(() => (status: PortalStatus | null) => status !== null && SETTLING.has(status.phase) ? 1_500 : 15_000, []);
  const { status, setStatus, mounted, refresh } = useServerStatus({ read: fetchPortal, delay });
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const request = useCallback(async (action: "start" | "stop", relay?: string, auth?: PortalAuth) => {
    setPending(true); setError(null);
    try {
      await requestPortal(action, relay, auth);
      if (mounted.current) {
        setStatus((previous) => previous ? { ...previous, phase: action === "start" ? "starting" : "stopping", error: null, ...(action === "stop" ? { url: null } : { auth: auth ?? previous.auth }) } : previous);
        refresh();
      }
    } catch (err) {
      if (mounted.current) setError(err instanceof Error ? err.message : String(err));
    } finally { if (mounted.current) setPending(false); }
  }, []);
  const busy = pending || (status !== null && SETTLING.has(status.phase));
  return { status, error, pending, busy, request };
}
