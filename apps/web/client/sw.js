/**
 * What these screens have in the one service worker of this Ovis: `/sw.js` is that of the earlier screens with this behind
 * it (scripts/service-worker-build.ts), so names of the two never meet. It leaves their pages and their alerts alone.
 *
 * It opens the page while its PC is off or far: keeps the newest one and its own files, and nothing of /v1.
 */
const PAGE = "/";
/** The page is kept under a name that no address has: the worker of an earlier Ovis, which somebody may go back to, looks for its own at `/`. */
const KEPT = "/~screens";
const SCREEN = /^\/(?:next(?:\/.*)?|index\.html|(?:pc\/[^/]+\/)*(?:(?:pane|file|settings|new)(?:\/.*)?)?)$/;
/** The earlier page opens for a moment for what only that has, and says so in its address. */
const isScreen = ({ pathname, searchParams }) => SCREEN.test(pathname) && !searchParams.has("today");
/** So long the PC may take before the kept page is shown instead. Longer where that is not all here yet: what it lacks may be gone from a PC that is only slow. */
const PATIENCE_MS = 1_500, HALF_MS = 10_000;
/** So long a kept page may take to say that it stands. */
const WORD_MS = 20_000;
const cache = caches.open("ovis-next"), pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
/** Under this name it has what the PC was told of this device for its alerts (apps/web/client/alerts.ts). */
const DEVICE = "/v1/alerts";
/** And under this one where the alert leads that was tapped last (apps/web/client/tapped.ts). */
const TAPPED = "/~tapped";

/**
 * What changes something at the PC goes past this worker, which only ever hands it on. Chrome loses most of what a page says as it is left
 * where that has to go through a worker: a setting that is saved then, or that a pairing code is over. Other browsers have no such routes.
 */
const CHANGES = ["POST", "PUT", "PATCH", "DELETE"];

self.addEventListener("install", (event) => {
  self.skipWaiting();
  // without them all goes as before, and the worker is to be there all the same
  event.addRoutes?.(CHANGES.map((requestMethod) => ({ condition: { requestMethod }, source: "network" }))).catch(() => {});
});
self.addEventListener("activate", (event) => { event.waitUntil(self.clients.claim()); });
/** What the PC said when a page was opened last, and how many pages have said that they stand. */
let opened, standing = 0;
// a page says so once it stands, and is kept then: that takes the line from nothing that somebody waits for. The first one came past this
self.addEventListener("message", (event) => {
  if (event.data?.keep !== PAGE) return;
  standing += 1;
  event.waitUntil((opened ?? fetch(PAGE)).then(keep).catch(() => {}));
  opened = undefined;
});

self.addEventListener("fetch", (event) => {
  const { request } = event, url = new URL(request.url), { origin, pathname } = url;
  if (request.method !== "GET" || origin !== location.origin) return;
  // a file that is opened alone or drawn in a frame is a page of its own, and so is the way back from a sign-in
  if (request.mode === "navigate") { if (isScreen(url)) event.respondWith(page(event)); }
  else if (pathname.startsWith("/next/assets/")) event.respondWith(file(event));
});

async function page(event) {
  const kept = await (await cache).match(KEPT);
  // until there is one the earlier page opens as it did, where the PC still has that at `/`
  if (!kept && typeof earlierPage === "function") return earlierPage(event);
  const fresh = fetch(event.request), said = opened = fresh.then((answer) => answer.clone()), before = standing;
  said.catch(() => {});
  if (!kept) return fresh;
  // what stands between here and the PC says 502 and the like when the PC is off
  const orKept = fresh.then((answer) => answer.status >= 500 ? kept : answer, () => kept), late = kept.clone().text().then((html) => pause(html.endsWith(" ") ? HALF_MS : PATIENCE_MS));
  const given = await Promise.race([orKept, late.then(() => kept)]);
  // one that breaks at its start never says that it stands, and would come again each time: what the PC has now takes its place all the same.
  // Each opening counts by itself: a phone ends this soon after its page, and an empty one is closed and opened again
  if (given === kept) event.waitUntil(pause(WORD_MS).then(() => before === standing && said.then(keep)).catch(() => {}));
  return given;
}

/** A file's name changes with what is in it, so a kept one is always right. A new one goes to the page as it comes, and is kept beside that. */
async function file(event) {
  const { request } = event, all = await cache, kept = await all.match(request);
  if (kept) return kept;
  const answer = await fetch(request);
  // a full disk takes nothing, and the page needs its file all the same
  if (isFile(answer)) event.waitUntil(all.put(request, answer.clone()).catch(() => {}));
  return answer;
}
/** An Ovis from before has a page for whatever it does not know. */
const isFile = (answer) => answer.ok && !answer.headers.get("content-type")?.includes("text/html");

/**
 * What draws diagrams, formulas and pictures is larger than all else together: it is kept once there was one to draw. And
 * what reaches a PC that is not this page's (apps/web/bridge/far.ts) once there was such a PC.
 */
const LARGE = /\/(?:diagram|maths|katex|picture|far|transport)-/;

/** One page after the other: each lets go of the files that are not its own. */
let keeping = Promise.resolve();
const keep = (answer) => keeping = keeping.then(() => keepPage(answer)).catch(() => {});

/** Keeps a page once its files are here too, and lets go of those of the page before it. */
async function keepPage(answer) {
  if (!answer.ok || answer.redirected || !answer.headers.get("content-type")?.includes("text/html")) return;
  const all = await cache, before = await (await all.match(KEPT))?.text(), html = await answer.clone().text();
  const files = [...html.matchAll(/"(\/next\/assets\/[^"]+)"/g)].map(([, path]) => path);
  // another page than ours, as one to sign in, or the one that is kept
  if (files.length === 0 || html === before) return;
  // two at a time, for whoever opens something meanwhile needs the line too
  const take = (paths) => { const rest = paths.values(); return Promise.all([1, 2].map(async () => { for (const path of rest) if (!await all.match(path)) await bring(path); })); };
  const bring = async (path) => {
    // all of it: one can be cut on its way, too
    const file = await fetch(path).then(async (answer) => new Response(await answer.blob(), answer)).catch(() => null);
    if (file && file.status < 500) return isFile(file) && all.put(path, file);
    // one that alone is not to be had takes no other with it. Where the PC has gone in the middle of it, the next visit goes on from there
    if (!(await fetch(PAGE)).ok) throw new Error(path);
  };
  await take(files);
  // its pictures and the parts it fetches later came before this was there to keep them; only its code names them. Where one of its own files is not here this ends: nothing opens without them
  const code = await Promise.all(files.map(async (path) => (await all.match(path)).text()));
  // the first one opens without a connection from here on. The blank says that some of its parts are not here yet
  if (before === undefined) await all.put(KEPT, new Response(`${html} `, answer));
  const named = [...new Set([...code.join().matchAll(/(?:assets|[`"']\.)\/([\w.-]+\.(?:png|svg|js|css|wasm))/g)].map(([, name]) => `/next/assets/${name}`))];
  // what draws terminals is as large as all of these together, and the last
  await take(named.filter((path) => !LARGE.test(path)).sort((a, b) => a.endsWith(".wasm") - b.endsWith(".wasm")));
  const more = await Promise.all(named.filter((path) => /\.(?:css|js)$/.test(path)).map(async (path) => (await all.match(path))?.text() ?? ""));
  // fonts are kept as the browser asks for them, and dropped once no file of this page names them any more
  const fonts = [...[...code, ...more].join().matchAll(/(?:assets|[(`"']\.)\/([\w.-]+\.woff2)/g)].map(([, name]) => `/next/assets/${name}`);
  const kept = new Set([KEPT, DEVICE, TAPPED, ...files, ...named, ...fonts]);
  // without the address it came by, which may have had a code in it
  await all.put(KEPT, new Response(html, answer));
  for (const { url } of await all.keys()) if (!kept.has(new URL(url).pathname)) await all.delete(url);
}

// ── Alerts (packages/api/alerts.ts sends them, `Alert` in packages/wire/v1.ts says what is in one) ─────────────────────

const ALERT_WORDS = {
  en: { elsewhere: "Answered elsewhere.", gone: "The question changed or was answered already. Tap to see it.", unsure: "The answer may not have arrived. Tap to see the question." },
  ko: { elsewhere: "다른 곳에서 답했어요.", gone: "질문이 바뀌었거나 이미 답했어요. 눌러서 확인하세요.", unsure: "답이 전달되지 않았을 수 있어요. 눌러서 질문을 확인하세요." },
  ja: { elsewhere: "ほかの場所で回答しました。", gone: "質問が変わったか、すでに回答されています。タップして確認してください。", unsure: "回答が届いていない可能性があります。タップして質問を確認してください。" },
  zh: { elsewhere: "已在其他地方回答。", gone: "问题已变化或已被回答。点按查看。", unsure: "回答可能没有送达。点按查看问题。" },
};
/** In the words of the page, which may be newer than this worker and speak more. */
const wordsOf = ({ language }) => ALERT_WORDS[language] ?? ALERT_WORDS.en;
/** So long the words that stand in for a call that is over stay. */
const OVER_MS = 8_000;
const LOOKS = { icon: "/icons/icon-192.png?v=sheep2", badge: "/icons/badge-96.png?v=sheep2" };
/** Words in the place of a call, which are none themselves: a page takes back only what has its `shown` (tray.ts). */
const quiet = (alert, body) => self.registration.showNotification(alert.title ?? "Ovis", { ...LOOKS, body, tag: alert.tag, silent: true, renotify: false, data: { ...alert, shown: undefined, buttons: [] } });

/** Those of the earlier screens have no mark. */
const ours = (alert) => typeof alert?.mark === "string";

self.addEventListener("push", (event) => {
  // a newer PC may send a kind of its own, and a push must show something
  const said = event.data?.json(), alert = said && { ...said, title: said.title ?? "Ovis", text: said.text ?? "" };
  if (ours(alert)) event.waitUntil(alert.kind === "over" ? takeBack(alert) : call(alert));
});
self.addEventListener("notificationclick", (event) => {
  const { data } = event.notification, option = event.action;
  if (!ours(data)) return;
  event.notification.close();
  event.waitUntil(option ? answer(data, option) : Promise.all([open(data), tapped(data)]));
});

/** The browser gave this device a new address, perhaps while no page is open: the PC is told as the page told it (apps/web/client/alerts.ts). */
self.addEventListener("pushsubscriptionchange", (event) => { event.waitUntil(moved(event)); });
// in turn with a page that turns them off
const moved = ({ newSubscription, oldSubscription }) => navigator.locks.request("ovis-next-alerts", async () => {
  const told = await (await cache).match(DEVICE);
  if (!told) return;
  const wanted = oldSubscription?.options.applicationServerKey ?? (newSubscription ? null : (await reach("/v1/alerts"))?.said?.key);
  const { endpoint, keys } = (newSubscription ?? await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: wanted })).toJSON();
  // where it does not get there, the next page that opens tells it
  await reach("/v1/alerts", "PUT", { ...await told.json(), endpoint, keys });
});

/** What the PC answers, asked again where it does not, for a phone that was asleep has no network yet; null where it never did. */
async function reach(path, method = "GET", wanted) {
  const asks = wanted ? { method, headers: { "content-type": "application/json" }, body: JSON.stringify(wanted) } : { method };
  for (const wait of [0, 2_000, 5_000]) {
    await pause(wait);
    const over = new AbortController(), timer = setTimeout(() => { over.abort(); }, 10_000);
    try {
      const answer = await fetch(path, { ...asks, signal: over.signal });
      // one to sign in, say, is no answer of the PC and has nothing of what it says
      if (answer.status < 500) return { said: await answer.json().catch(() => null) };
    } catch { /* once more */ } finally { clearTimeout(timer); }
  }
  return null;
}

/** `crypto.randomUUID` is younger than some browsers this runs in. */
function newId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = bytes[6] & 0x0f | 0x40;
  bytes[8] = bytes[8] & 0x3f | 0x80;
  return [...bytes].map((byte, i) => (i === 4 || i === 6 || i === 8 || i === 10 ? "-" : "") + byte.toString(16).padStart(2, "0")).join("");
}

const windows = async () => (await self.clients.matchAll({ type: "window", includeUncontrolled: true })).filter(({ url }) => isScreen(new URL(url)));
const isSeen = (all) => all.some(({ visibilityState }) => visibilityState === "visible");

async function call(alert) {
  const before = new Set((await self.registration.getNotifications({ tag: alert.tag })).map(({ data }) => data?.shown)), all = await windows(), silent = isSeen(all);
  await self.registration.showNotification(alert.title, {
    ...LOOKS, body: alert.text, tag: alert.tag, data: { ...alert, shown: newId() }, silent, renotify: !silent,
    actions: (alert.buttons ?? []).map(({ option, label }) => ({ action: option, title: label })),
  });
  // an iPhone keeps the one before beside the new one, whatever its tag. Elsewhere the one from before stands for the new one now, so they are asked for again
  for (const old of await self.registration.getNotifications({ tag: alert.tag })) if (before.has(old.data?.shown)) old.close();
  // it may have been long on its way, and an open page knows whether it is over by now (tray.ts)
  for (const window of all) window.postMessage({ shown: alert.tag });
}

/** Takes back the call that is over, and no other: a newer one of the same pane stays. */
async function takeBack(alert) {
  const shown = await self.registration.getNotifications(), mine = shown.filter(({ data }) => data?.tag === alert.tag && data.mark === alert.mark);
  // a browser shows words of its own when a push leaves nothing to see
  if (isSeen(await windows()) || shown.length > mine.length) return mine.forEach((old) => old.close());
  await quiet({ ...alert, ...mine[0]?.data }, wordsOf(alert).elsewhere);
  // the push is over before: the browser looks then whether something is there, and holds the next push until then
  setTimeout(() => { void self.registration.getNotifications({ tag: alert.tag }).then((all) => { for (const old of all) if (old.data?.mark === alert.mark) old.close(); }); }, OVER_MS);
}

/** Where the PC with the alert's pane is: another one answers and is shown behind the one that sent the alert. */
const behind = ({ pc }) => pc === undefined ? "" : `/pc/${encodeURIComponent(pc)}`;

/** Answers from the alert. Whoever does not hear that it arrived is told so. */
async function answer(alert, option) {
  // the PC knows a request that it had before
  const answered = await reach(`${behind(alert)}/v1/panes/${encodeURIComponent(alert.pane)}/answer`, "POST", { request: newId(), question: alert.question, options: [option], text: null });
  const result = answered?.said?.result, words = wordsOf(alert);
  if (result !== "delivered") await unanswered(alert, result === "gone" ? words.gone : words.unsure);
}
async function unanswered(alert, body) {
  // what the pane calls for now says more
  if ((await self.registration.getNotifications({ tag: alert.tag })).length === 0) await quiet(alert, body);
}

/** That it was tapped is for the anonymous counts, and told only where the PC counted as it sent this. */
const tapped = async ({ since }) => since !== undefined && fetch("/v1/alerts/opened", { method: "POST", body: JSON.stringify({ since }) }).catch(() => {});

/** Of two taps the last one counts, whichever window comes to the front first. */
let taps = 0;
async function open(alert) {
  const tap = ++taps;
  const there = alert.pane ? `${behind(alert)}/pane/${encodeURIComponent(alert.pane)}${alert.page ? "/web/-" : ""}${alert.ws ? `?ws=${encodeURIComponent(alert.ws)}` : ""}` : PAGE;
  // an iPhone starts an app that was ended at its first page, whatever address it is given: that page looks here where to go. In one with what else is waited for, as a browser opens a window only for so long after the tap
  const [all] = await Promise.all([windows(), alert.pane && cache.then((all) => all.put(TAPPED, Response.json({ open: there, at: Date.now() }))).catch(() => {})]);
  // a window from before an update may still show the earlier page, which knows a pane by these names, or these screens at /next
  const said = (to) => ({ open: new URL(to.url).pathname.startsWith("/next") ? `/next${there}` : there, ...alert.pane && { type: "select-pane", pane_id: alert.pane, machine_id: alert.pc ?? "local", workspace_id: alert.ws ?? null, view: "chat" } });
  const window = all.find(({ focused }) => focused) ?? all[0];
  if (!window) {
    const begun = await self.clients.openWindow(there);
    // and one that stands at another place by now has looked already
    if (begun && tap === taps && new URL(begun.url).pathname !== new URL(there, location.origin).pathname) begun.postMessage(said(begun));
    return;
  }
  // before it is in front, for a phone may refuse that; and after, for a page that slept did not hear it
  window.postMessage(said(window));
  await window.focus().then(() => tap === taps && window.postMessage(said(window)), () => tap === taps && self.clients.openWindow(there));
}
