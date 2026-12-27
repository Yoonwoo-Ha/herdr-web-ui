import { useMemo, useRef } from "react";
import type { AgentStatus } from "../../../../packages/protocol/protocol.ts";
import type { Language } from "./i18n.ts";
import { alertPrefs } from "./settings.ts";
import type { Settings } from "./settings-model.ts";
import { useAlertFilters, withAlertFilters } from "../../../../next/bridge/lib/alertFilters.ts";

export function useAlertPrefs({ settings, resolvedLanguage }: { settings: Settings; resolvedLanguage: Language }) {
  const filters = useAlertFilters();
  const alerts = useMemo(() => withAlertFilters(alertPrefs(settings, resolvedLanguage), filters), [settings.alertInput, settings.alertDone, resolvedLanguage, filters]);
  const alertsRef = useRef(alerts);
  alertsRef.current = alerts;
  const alertsOn = settings.alertsOn;
  const alertsOnRef = useRef(alertsOn);
  alertsOnRef.current = alertsOn;
  return { alerts, alertsRef, alertsOn, alertsOnRef };
}

export function useAlertRefs({ settings }: { settings: Settings }) {
  const statusRef = useRef<Map<string, AgentStatus>>(new Map());
  const turnStartRef = useRef<Map<string, number>>(new Map());
  const lastTurnRef = useRef<Map<string, number>>(new Map());
  const alertSoundRef = useRef(settings.alertSound);
  alertSoundRef.current = settings.alertSound;
  return { statusRef, turnStartRef, lastTurnRef, alertSoundRef };
}
