import { useCallback, useEffect, useRef, useState } from "react";
import { LOCAL_MACHINE } from "../../../../packages/protocol/machines.ts";
import { paneLifetimes } from "./paneLifetime.ts";
import { fetchHealth } from "./api.ts";
import type { HealthInfo } from "@ovis/sdk/host";
import { applyHealthRead, healthFreshness, machineHealth, type HealthBook } from "./healthPresentation.ts";
import { sameData } from "./useMachineRoster.ts";
import { CarrierDownError } from "../../../../next/bridge/lib/transport.ts";

export function useLocalHealth() {
  const healthBook = useRef<HealthBook<HealthInfo>>(new Map());
  const healthReads = useRef(0);
  const [localHealth, setLocalHealth] = useState<{ confirmed: HealthInfo | null; failures: number }>({ confirmed: null, failures: 0 });
  const health = localHealth.confirmed;
  const localFreshness = healthFreshness(localHealth);
  const shownHealth = localFreshness === "unavailable" ? null : health;

  const readLocalHealth = useCallback(async () => {
    const read = ++healthReads.current;
    // a read the reconnecting relay carrier never sent is no answer from the PC: the header says Reconnecting
    const answer = await fetchHealth().then((value) => ({ ok: true, value }) as const, (error: unknown) => error instanceof CarrierDownError ? null : ({ ok: false }) as const);
    if (answer === null) return;
    const book = applyHealthRead(healthBook.current, "local", read, answer);
    if (book === healthBook.current) return;
    healthBook.current = book;
    const { confirmed, failures } = machineHealth(book, "local");
    setLocalHealth((previous) => sameData(previous, { confirmed, failures }) ? previous : { confirmed, failures });
  }, []);

  // a runtime switch, from this page or any other device: snapshots of a runtime this page left may come back
  // (herdr's TUI names no runtime in its health: it is herdr's)
  const localRuntime = health?.herdr ? health.herdr.runtime ?? "herdr" : null;
  const seenRuntime = useRef<string | null>(null);
  useEffect(() => {
    if (localRuntime === null) return;
    if (seenRuntime.current !== null && seenRuntime.current !== localRuntime) paneLifetimes.runtimeChanged(LOCAL_MACHINE);
    seenRuntime.current = localRuntime;
  }, [localRuntime]);
  return { localHealth, health, localFreshness, shownHealth, readLocalHealth };
}
