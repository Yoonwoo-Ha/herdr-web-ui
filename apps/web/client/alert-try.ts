import { within } from "./outbox.ts";
import { alerts, fetch, type Tried } from "./way.ts";

export type { Tried } from "./way.ts";
const READY_MS = 10_000;
/** Sends one to this device, now. */
export async function tryAlert(): Promise<Tried> {
  if (alerts) return alerts.test();
  const subscription = await (await navigator.serviceWorker.getRegistration("/"))?.pushManager.getSubscription();
  if (!subscription) return "missing";
  const answer = await fetch("/api/push/test", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ endpoint: subscription.endpoint }), signal: within(READY_MS) });
  // whatever stands before the PC may answer with a page of its own
  if (answer.status === 204) return "sent";
  const said = await answer.json().catch(() => null) as { error?: { code?: string } } | null;
  return ({ subscription_not_found: "missing", subscription_gone: "gone", read_only: "watch" } as const)[said?.error?.code ?? ""] ?? "failed";
}
