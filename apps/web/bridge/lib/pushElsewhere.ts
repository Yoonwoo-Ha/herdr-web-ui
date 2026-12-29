/** What of a ServiceWorkerRegistration is needed to end its push subscription. */
export interface PushHolder {
  readonly scope: string;
  readonly pushManager: { getSubscription(): Promise<{ unsubscribe(): Promise<boolean> } | null> };
}

/**
 * Alerts are switched once for the site, while a browser at the hosted app holds one subscription for each PC, in the
 * worker of that PC's pages (apps/web/bridge/lib/shellMode.ts). Those of the PCs whose pages are not open are ended here, in the browser,
 * so a PC that is away needs no answer: its next push finds the subscription gone and it forgets it. `holders` are the
 * PCs' workers and `own` is this page's, whose subscription lib/push.ts ends with its PC told. What the browser could not end now is
 * ended the next time a page with alerts off loads or comes back into view (apps/web/src/lib/useNotifications.ts).
 */
export async function endOtherSubscriptions(holders: readonly PushHolder[], own: string | undefined, off: () => boolean): Promise<void> {
  await Promise.all(holders.map(async ({ scope, pushManager }) => {
    if (scope === own) return;
    try {
      const subscription = await pushManager.getSubscription();
      // turned on again meanwhile: that PC's page may have made this one
      if (subscription === null || !off()) return;
      if (!await subscription.unsubscribe()) console.warn("the browser kept another PC's push subscription");
    } catch (error) {
      console.warn("could not end another PC's push subscription", error);
    }
  }));
}
