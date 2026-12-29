export type NotificationPaneView = "chat" | "terminal";
export type NotificationTarget = { machine_id: string; pane_id: string; view?: NotificationPaneView; workspace_id?: string };
type Target = NotificationTarget;
type Select = (target: Target) => void;

type MessageSource = { addEventListener: (type: string, listener: (event: Event) => void) => void };

/**
 * The event the Android app dispatches on an open page's window with a tapped alert's "select-pane"
 * as its data (PCStore.selectionScript): a page on plain http has no navigator.serviceWorker. Taken
 * as the worker's message is, and cancelled, so the app knows this page heard it and does not
 * dispatch it on the worker as well, as it does for an older page.
 */
export const SELECT_PANE_EVENT = "ovis-select-pane";

export function notificationTargets(source?: MessageSource, page?: MessageSource): (select: Select) => () => void {
  let pending: Target | null = null;
  let consumer: Select | null = null;
  const take = (target: Target): void => {
    if (consumer) consumer(target);
    else pending = target;
  };
  const receive = (event: Event) => {
    const data = (event as Partial<MessageEvent>).data as { type?: unknown; pane_id?: unknown; machine_id?: unknown; view?: unknown; workspace_id?: unknown } | null;
    if (data?.type !== "select-pane" || typeof data.pane_id !== "string") return;
    const target: Target = {
      machine_id: typeof data.machine_id === "string" ? data.machine_id : "local",
      pane_id: data.pane_id,
    };
    if (data.view === "chat" || data.view === "terminal") target.view = data.view;
    if (typeof data.workspace_id === "string" && data.workspace_id !== "") target.workspace_id = data.workspace_id;
    take(target);
  };
  source?.addEventListener("message", receive);
  page?.addEventListener(SELECT_PANE_EVENT, (event) => {
    event.preventDefault();
    receive(event);
  });
  return (select) => {
    consumer = select;
    const target = pending;
    pending = null;
    if (target) select(target);
    return () => { if (consumer === select) consumer = null; };
  };
}
