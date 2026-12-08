/** Conflicting values for each display, probe and obsolete opening key on these surfaces.
 * Account/relay databases and the current history entry intentionally do not live here. */
export function seedOpenCaches(local: Storage, tab: Storage, account: string, pc: string, endpoint: string): void {
  const now = Date.now();
  for (const [key, value] of Object.entries({
    "ovis:settings": JSON.stringify({ language: "en" }), [`ovis:pc-collapsed:shell-pc-${pc}`]: "1",
    "ovis-relay-versions": JSON.stringify([[pc, { version: "0.0.1", outdated: true }]]),
    "ovis-last-pc": pc, "ovis-account-pcs": JSON.stringify({ account, pcs: [{ server_id: pc, name: "obsolete" }] }),
    "ovis-removed-pcs": JSON.stringify({ [pc]: "hidden" }), [`ovis-new-pc:${pc}`]: String(now - 1),
    [`ovis:seen-pcs:${account}`]: JSON.stringify({ v: 1, account, pcs: { [endpoint]: { since: 1, last: 2, how: "none" } } }),
    [`ovis:declined-pc:${account}::${pc}`]: "", [`ovis-account-pc-retry:${pc}`]: JSON.stringify({ at: now, count: 8, pcs: { [pc]: now + 60000 } }),
    "ovis-pc-check-at": String(now), "ovis-pc-check-returned": `${now} ${now - 1}`, "ovis-pc-check-cursor": "7",
  })) local.setItem(key, value);
  for (const [key, value] of Object.entries({
    "ovis-launched-pc": pc, "ovis-launch-account": "1", "ovis-launch-tried": JSON.stringify([pc]),
    "ovis-launch-join": pc, "ovis-confirmed-pc": pc, "ovis-typed-join": pc, "ovis-typed-code": pc, "ovis-device-only-pc": pc,
    "ovis-confirmed-sign-in": JSON.stringify({ server_id: pc, sign_in_id: "obsolete" }), "ovis-add-pc-sheet": JSON.stringify({ server_id: pc, mode: "new" }),
    "ovis-pairing-return": JSON.stringify({ server_id: pc }), [`ovis-unseen-retry:launch-test:${pc}`]: "1", [`ovis-relay-hint:${pc}`]: "wss://relay-eu.ovis.sh",
    "ovis-relay-versions": JSON.stringify([[pc, { version: "0.0.1", outdated: true }]]),
    "ovis:relay-skew-reloads": "[]", "ovis:shell-load-reload": "1",
  })) tab.setItem(key, value);
}
