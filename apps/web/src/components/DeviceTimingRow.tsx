import { useEffect, useState } from "react";
import { Gauge } from "lucide-react";
import { LOCAL_MACHINE } from "../../../../packages/protocol/machines.ts";
import { copyText } from "../../../../next/bridge/lib/clipboard.ts";
import { readDeviceTimingReport, subscribeDeviceTimings } from "../lib/deviceTimings.ts";
import { useT } from "../lib/i18n.ts";
import { tally, usageCounters, useShownCount } from "../lib/usageCounters.ts";
import { SettingsRow } from "./SettingsControls.tsx";

/** Inside the row, which a search in Settings leaves out when it does not match. */
function DeviceTimingShown() {
  useShownCount("device_timing", true, LOCAL_MACHINE);
  return null;
}

export function DeviceTimingRow() {
  const t = useT();
  const [report, setReport] = useState(readDeviceTimingReport);
  const [copy, setCopy] = useState<"ready" | "pending" | "copied" | "failed">("ready");
  useEffect(() => {
    const refresh = () => setReport(readDeviceTimingReport());
    const unsubscribe = subscribeDeviceTimings(refresh);
    refresh();
    return unsubscribe;
  }, []);
  const timing = report.count === 0 ? t("No timings recorded yet.")
    : report.firstScreenMedian === null ? t("Recorded timings: {count}", { count: report.count })
    : t("First screen: {ms} ms median", { ms: report.firstScreenMedian });
  const note = copy === "copied" ? t("Copied") : copy === "failed" ? t("Couldn't copy. Try again.") : timing;
  const copyReport = () => {
    if (copy === "pending") return;
    const { text } = readDeviceTimingReport();
    if (text === "") { setCopy("failed"); return; }
    tally(() => usageCounters.count("device_timing_copy"));
    setCopy("pending");
    void copyText(text).then((ok) => setCopy(ok ? "copied" : "failed"));
  };
  return <SettingsRow icon={Gauge} label={t("This device's speed")}
    condition={<span className="settings-condition tabular-nums" role="status">{note}</span>}>
    <DeviceTimingShown />
    <button type="button" className="btn" disabled={report.count === 0} aria-disabled={copy === "pending" || undefined} onClick={copyReport}>{t("Copy")}</button>
  </SettingsRow>;
}
