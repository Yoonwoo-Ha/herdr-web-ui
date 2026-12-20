import { useContext } from "react";

import type { Machine } from "../../../../packages/protocol/machines.ts";
import { useT } from "../lib/i18n.ts";
import { formatUptime } from "../lib/systemReport.ts";
import { useRelayUsage } from "../lib/useRelayUsage.ts";
import { formatRelayBytes } from "./AccountSection.tsx";
import { matchesSettingsQuery, SettingsGroup, SettingsQuery } from "./SettingsControls.tsx";

const NUMBER_HEAD = "min-w-16 p-0 pb-1.5 ps-3 text-end font-medium";
const NUMBER_CELL = "p-0 py-1.5 ps-3 text-end text-sm font-medium text-text whitespace-nowrap";

/** One PC's sums, drawn only once that PC said it passed something through the relay. */
function PcRelayUsage({ machine }: { machine: Machine }) {
  const t = useT();
  const usage = useRelayUsage(machine);
  if (usage === null) return null;
  const sums = [
    { label: t("Since Ovis started {duration} ago", { duration: formatUptime(usage.session.seconds, t) }), sum: usage.session },
    { label: t("Today|relay data"), sum: usage.today },
    { label: t("Last 7 days|relay data"), sum: usage.last_7_days },
  ];
  return (
    <div className="settings-item relay-usage-pc" data-machine={machine.id}>
      <table className="w-full border-collapse tabular-nums">
        <caption className="pb-2 text-start">
          <span className="settings-label">{machine.name}</span>
          {machine.kind === "local" && <span className="devices-kind is-self">{t("This PC")}</span>}
        </caption>
        <thead className="border-b border-border-hairline">
          <tr className="text-meta font-medium text-text-dim">
            <td className="p-0 pb-1.5" />
            <th scope="col" className={NUMBER_HEAD}>{t("Sent|relay data")}</th>
            <th scope="col" className={NUMBER_HEAD}>{t("Received|relay data")}</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border-hairline">
          {sums.map(({ label, sum }) => (
            <tr key={label}>
              <th scope="row" className="w-full p-0 py-1.5 pe-2 text-start text-meta font-normal text-text-dim">{label}</th>
              <td className={NUMBER_CELL}>{formatRelayBytes(sum.sent)}</td>
              <td className={NUMBER_CELL}>{formatRelayBytes(sum.received)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Settings → PCs & devices: what each PC of this page's list sent and received through the relay, as that PC counted
 * itself (GET /api/relay/usage). A PC that passed nothing through it draws nothing, and the group is hidden while no
 * PC draws.
 */
export function RelayUsageGroup({ machines }: { machines: readonly Machine[] }) {
  const t = useT();
  const words = useContext(SettingsQuery);
  const title = t("Relay data");
  // a search finds this group by its title alone: one that does not name it asks no PC
  if (words.length > 0 && !matchesSettingsQuery(words, title)) return null;
  const listed = [...machines].sort((a, b) => Number(b.kind === "local") - Number(a.kind === "local"));
  return (
    <SettingsGroup title={title} section="relay-usage" className="[&:not(:has(.relay-usage-pc))]:hidden"
      note={t("What each PC sent and received through the Ovis relay. A direct connection on the same Wi-Fi or over Tailscale is not counted.")}>
      {listed.map((machine) => <PcRelayUsage key={machine.id} machine={machine} />)}
    </SettingsGroup>
  );
}
