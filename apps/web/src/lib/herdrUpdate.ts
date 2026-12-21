import { useCallback, useEffect, useMemo, useState } from "react";
import type { HerdrUpdateStatus } from "../../../../packages/protocol/update.ts";
import { fetchHerdrUpdate, requestHerdrUpdate } from "./api.ts";
import { useServerStatus } from "./useServerStatus.ts";

/**
 * herdr itself, updated from Settings: the server runs `herdr update --handoff` on its own PC
 * (apps/host/services/updates/herdr-update.ts). Asked only while Settings is open; an update in progress is
 * followed closely, since it replaces the herdr server under the open terminals.
 */
export function useHerdrUpdate(enabled: boolean) {
  const delay = useMemo(() => (status: HerdrUpdateStatus | null) => status?.phase === "updating" ? 1_500 : 15_000, []);
  const { status, setStatus, mounted, refresh } = useServerStatus({ read: fetchHerdrUpdate, delay, enabled });
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  useEffect(() => {
    if (!enabled) { setPending(false); setError(null); }
  }, [enabled]);

  const request = useCallback(async () => {
    setPending(true); setError(null);
    try {
      await requestHerdrUpdate();
      if (mounted.current) {
        setStatus((previous) => previous ? { ...previous, phase: "updating", output: null } : previous);
        refresh();
      }
    } catch (err) {
      if (mounted.current) setError(err instanceof Error ? err.message : String(err));
    } finally { if (mounted.current) setPending(false); }
  }, []);
  const busy = pending || status?.phase === "updating";
  return { status, error, busy, request };
}
