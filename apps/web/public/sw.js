// Service worker for Ovis. Policy: navigations are network-first (so a
// fresh build always wins when online) falling back to the cached shell when
// offline; static assets (hashed bundles, icons, favicons) are cache-first since
// they are content-addressed or rarely change. The web manifest is not: its URL
// never changes and the browser rereads it to update the installed app, so a
// cached copy would pin every install to its first manifest.
// Nothing is precached. The typefaces are /assets/ files too (src/fonts/fonts.css): Pretendard
// comes as 92 chunks split by unicode-range and the browser asks only for those whose characters
// a page draws, so each is cached as it is first fetched and a phone that has shown Korean once
// draws it offline. Never list them for install: that would download all 3 MB on every device.
// A new cache starts empty for the same reason, so the cache of the name before it is kept
// until this one holds a shell and the files it starts with: the page that brought this worker
// was loaded through the old one, and its shell, bundles and font chunks are all there. Deleted
// at activation, the first reload without a network would find no shell at all.
const CACHE_NAME = "ovis-v6-sheep";
const BUILD = "";
const BUILD_FILES = null;
const CACHE = BUILD ? `${CACHE_NAME}-${BUILD}` : CACHE_NAME;
const FILES = "ovis-files-v1";
const buildFiles = BUILD_FILES ? new Set(BUILD_FILES) : null;

function ofThisBuild(pathname) {
  return !buildFiles || buildFiles.has(pathname);
}

const CACHE_FIRST_PATHS = new Set([
  "/favicon.png",
  "/favicon.ico",
  "/apple-touch-icon.png",
]);

function isCacheFirst(pathname) {
  if (pathname.startsWith("/assets/") || pathname.startsWith("/icons/")) return true;
  return CACHE_FIRST_PATHS.has(pathname);
}

function isLongLived(pathname) {
  if (pathname.startsWith("/icons/") || CACHE_FIRST_PATHS.has(pathname)) return true;
  return pathname.startsWith("/assets/") && /\.(woff2?|ttf)$/.test(pathname);
}

function isPage(response) {
  return (response.headers.get("content-type") || "").startsWith("text/html");
}

self.addEventListener("install", (event) => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

function shellFiles(html) {
  const files = new Set();
  for (const [, path] of html.matchAll(/<(?:script|link)\b[^>]*?\s(?:src|href)="(\/assets\/[^"?#]+\.(?:js|css))"/g)) files.add(path);
  return [...files];
}

async function fileFor(path) {
  const older = await caches.match(path);
  if (older && !isPage(older)) return older;
  try {
    const response = await fetch(path);
    return response.ok && response.type === "basic" && !isPage(response) ? response : null;
  } catch (err) {
    return null;
  }
}

/** The page of the new screens (next/) in a PC's scope of the hosted shell is another one than today's, and kept beside it. */
const NEXT_PAGE = "/next/";
/** And that of 0.5.19, for a PC that still runs it (scripts/before-shell.ts). */
const BEFORE_PAGE = "/before/";
const pageOf = (pathname) => RELAY_RESOURCES && /^\/s\/[^/]+(\/(?:next|before)\/)$/.exec(pathname)?.[1] || "/";

/**
 * The page just fetched becomes this cache's `page` once the cache holds every file that shell
 * starts with: the worker before may have answered them, and a network that drops before the
 * page asks again must not leave a shell without them.
 */
async function keepShell(response, spare, page = "/") {
  const html = await response.clone().text();
  // the new screens' part keeps their page itself; this app's own stays for whoever goes back to an Ovis that opens with it
  if (HAS_SCREENS && html.includes('"/next/assets/')) return;
  const cache = await caches.open(CACHE);
  for (const path of shellFiles(html)) {
    if (await cache.match(path)) continue;
    const file = await fileFor(path);
    if (!file) return;
    await cache.put(path, file);
  }
  await cache.put(page, response);
  const files = await caches.open(FILES);
  // "ovis-next" is the cache of the new screens' part of this worker (apps/web/client/sw.js)
  const names = (await caches.keys()).filter((name) => name !== CACHE && name !== FILES && name !== spare && name !== "ovis-next");
  const retired = [];
  for (const name of names) {
    const old = await caches.open(name);
    // the other pages stay with their files until each was fetched anew itself; a build without one of them fetches none
    const comes = (other) => other === "/" || other === page || html.includes(other === NEXT_PAGE ? '<meta name="ovis-next"' : '<meta name="ovis-before"') || page === BEFORE_PAGE;
    let waits = false;
    for (const other of ["/", NEXT_PAGE, BEFORE_PAGE]) if (other !== page && comes(other) && (await old.match(other)) && !(await cache.match(other))) waits = true;
    if (waits) continue;
    const oldShell = await old.match(page);
    const starts = new Set(oldShell ? shellFiles(await oldShell.text()) : []);
    retired.push(name);
    for (const request of await old.keys()) {
      const path = new URL(request.url).pathname;
      const into = isLongLived(path) ? files
        : starts.has(path) || (buildFiles && buildFiles.has(path)) ? cache : null;
      if (!into || (await into.match(request))) continue;
      const file = await old.match(request);
      if (file && !isPage(file)) await into.put(request, file);
    }
  }
  await Promise.all(retired.map((name) => caches.delete(name)));
}

async function cachedShell(page) {
  return (await keptShell(page))?.response;
}

const FRESH_SHELL = "/__ovis-fresh-shell";
const KEPT_SHELL_MS = 24 * 60 * 60 * 1000;

async function takeFreshRequest() {
  return (await caches.open(FILES)).delete(`${FRESH_SHELL}/${shellServerId()}`);
}

function keptRecently(response) {
  const at = Date.parse(response.headers.get("date") || "");
  return Number.isFinite(at) && Date.now() - at < KEPT_SHELL_MS;
}

async function keptShell(page = "/") {
  for (const name of [CACHE, ...(await caches.keys()).filter((name) => name !== CACHE && name !== FILES)]) {
    const response = await (await caches.open(name)).match(page);
    if (response) return { response, cache: name };
  }
  return null;
}

// Only the shell build stamps this contract. Server-served workers keep their fetch behavior.
const RELAY_RESOURCES = null;

if (RELAY_RESOURCES) self.addEventListener("message", (event) => {
  // what this worker knows and one from before does not: a PC's files by an address, and the page of the new screens
  if (event.data?.type === "ovis-relay-resources-v1" || event.data?.type === "ovis-next") event.ports[0]?.postMessage({ type: event.data.type });
});

/** A page of this PC's app: its scope on this origin, not its render host or a file under `~`. */
function ofThisPcApp(url, scope) {
  try {
    const address = new URL(url);
    return address.origin === self.location.origin && address.pathname.startsWith(scope) && !address.pathname.startsWith(`${scope}~`);
  } catch { return false; }
}

/**
 * Whether this PC's own app asked: what a PC's own server gets from its SameSite=Strict cookie,
 * which another site's link or frame never carries. The Sec-Fetch-* headers are added after the
 * worker, so it cannot read them: a navigation (a tab, a frame, a download) counts by the page it
 * came from, and any other request by the page that made it. No referrer (a typed address, or a
 * page that withheld it) is refused too.
 */
async function askedByThisPc(event, scope) {
  if (event.request.mode === "navigate") return ofThisPcApp(event.request.referrer, scope);
  const client = event.clientId ? await self.clients.get(event.clientId) : undefined;
  return client !== undefined && ofThisPcApp(client.url, scope);
}

/** No caching, including errors. Only controlled windows in this PC's registration are eligible. */
async function relayResourceResponse(event, target) {
  const { request } = event;
  const scope = new URL(self.registration.scope).pathname;
  if (!(await askedByThisPc(event, scope))) {
    return new Response("Open this file from Ovis.", { status: 403, headers: { "cache-control": "no-store" } });
  }
  const windows = await self.clients.matchAll({ type: "window" });
  for (const client of windows) {
    const address = new URL(client.url);
    if (address.origin !== self.location.origin || !address.pathname.startsWith(scope)
      || address.pathname.startsWith(`${scope}~`)) continue;
    request.signal.throwIfAborted();
    const answer = await new Promise((resolve, reject) => {
      const channel = new MessageChannel();
      const port = channel.port1;
      let reader;
      const finish = () => {
        clearTimeout(timer);
        request.signal.removeEventListener("abort", aborted);
        port.close();
      };
      const aborted = () => {
        port.postMessage({ type: "abort" });
        if (reader) void reader.cancel(request.signal.reason);
        finish();
        reject(request.signal.reason);
      };
      const timer = setTimeout(() => {
        port.postMessage({ type: "abort" });
        finish();
        resolve(null);
      }, 5000);
      request.signal.addEventListener("abort", aborted, { once: true });
      port.onmessage = (event) => {
        clearTimeout(timer);
        const data = event.data;
        if (!data?.available) { finish(); resolve(null); return; }
        if (data.status === undefined) return;
        const headers = new Headers(data.headers.filter(([name]) => RELAY_RESOURCES.headers.includes(name.toLowerCase())));
        // A paired PC is not trusted with the shell origin shared by every other PC.
        // PDF uses Chrome's isolated viewer, which refuses sandboxed documents. nosniff
        // keeps HTML disguised as PDF out of the HTML parser; script-src also forbids
        // shell-origin script. Rendered HTML runs separately at ~render, not this route.
        const pdf = headers.get("content-type")?.split(";")[0].trim().toLowerCase() === "application/pdf";
        // Only the shell may frame a PC's file, as only the app frames a file of the PC's own server.
        headers.append("content-security-policy", `${pdf ? "" : "sandbox; "}default-src 'none'; script-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'self'`);
        headers.set("x-frame-options", "SAMEORIGIN");
        headers.set("x-content-type-options", "nosniff");
        reader = data.body?.getReader();
        const body = reader ? new ReadableStream({
          async pull(controller) {
            try {
              const next = await reader.read();
              if (next.done) { controller.close(); finish(); }
              else controller.enqueue(next.value);
            } catch (error) { controller.error(error); finish(); }
          },
          async cancel(reason) {
            port.postMessage({ type: "abort" });
            await reader.cancel(reason);
            finish();
          },
        }, { highWaterMark: 0 }) : null;
        resolve(new Response(body, { status: data.status, headers }));
        if (!body) finish();
      };
      client.postMessage({
        type: "ovis-relay-resource", id: crypto.randomUUID(), serverId: scope.split("/")[2],
        target, headers: [...request.headers].filter(([name]) => RELAY_RESOURCES.requestHeaders.includes(name)),
      }, [channel.port2]);
    });
    if (answer) return answer;
  }
  return new Response("Open this PC in Ovis to load its files.", { status: 503, headers: { "cache-control": "no-store" } });
}

/** This app's page. The new screens' part of this worker asks for it too, until it keeps one of theirs (apps/web/client/sw.js). */
async function earlierPage(event) {
  const { request } = event, url = new URL(request.url);
  const page = pageOf(url.pathname);
  let kept = null;
  try {
    const fresh = RELAY_RESOURCES ? await takeFreshRequest() : false;
    kept = RELAY_RESOURCES && !fresh ? await keptShell(page) : null;
  } catch (err) { }
  if (kept && keptRecently(kept.response)) {
    event.waitUntil(fetch(request)
      .then((response) => (response.ok ? keepShell(response, kept.cache, page) : undefined))
      .catch(() => undefined));
    return kept.response;
  }
  let response;
  try {
    response = await fetch(request);
  } catch (err) {
    // today's page stands in for the new one where that is not kept yet
    return (await cachedShell(page)) || (await cachedShell("/")) || Response.error();
  }
  if (response.ok) {
    // not awaited: the page gets its shell as it comes, and the worker lives until the
    // copy is kept (a put reads the whole body).
    event.waitUntil(keepShell(response.clone(), undefined, page).catch(() => undefined));
  }
  return response;
}

/** What the new Ovis (next/) asks of this PC or another. */
const NEW_OVIS = /^\/(?:next|(?:pc\/[^/]+\/)?v1)(?:\/|$)/;
/** Whether a build put the new screens' part of this worker behind it (scripts/service-worker-build.ts). */
const HAS_SCREENS = false;
/** The screens of the new Ovis on the page of a PC, which its part of this worker opens (apps/web/client/sw.js). */
const SCREEN = /^\/(?:next(?:\/.*)?|index\.html|(?:pc\/[^/]+\/)*(?:(?:pane|file|settings|new)(?:\/.*)?)?)$/;

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/") || url.pathname === "/ws") return;
  if (NEW_OVIS.test(url.pathname)) return;

  if (RELAY_RESOURCES) {
    const scope = new URL(self.registration.scope).pathname;
    if (url.pathname === `${scope}~render` || url.pathname === `${scope}before/~render`) return;
    if (url.pathname.startsWith(`${scope}~`)) {
      const target = url.pathname.slice(scope.length + 1) + url.search;
      if (/^\/s\/[0-9a-f]{32}\/$/.test(scope) && new RegExp(RELAY_RESOURCES.target).test(target)) {
        event.respondWith(relayResourceResponse(event, target));
      }
      return;
    }
  }

  // a sign-in's return carries its code in the address: never answered or kept by this worker
  if (request.mode === "navigate" && url.pathname === "/callback") return;
  if (HAS_SCREENS && request.mode === "navigate" && SCREEN.test(url.pathname) && !url.searchParams.has("today")) return;
  if (request.mode === "navigate") {
    event.respondWith(earlierPage(event));
    return;
  }

  if (isCacheFirst(url.pathname)) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(isLongLived(url.pathname) ? FILES : CACHE);
        const own = await cache.match(request);
        if (own) return own;
        const older = await caches.match(request);
        if (older && !isPage(older)) {
          // a file only the cache of the name before still holds, asked for while the new shell's
          // copy is being kept: it is kept here too, so keepShell's retirement of that cache does
          // not take the only copy of a file the new shell uses.
          if (ofThisBuild(url.pathname)) event.waitUntil(cache.put(request, older.clone()).catch(() => undefined));
          return older;
        }
        const response = await fetch(request);
        if (response.ok && response.type === "basic" && !isPage(response)) {
          void cache.put(request, response.clone());
        }
        return response;
      })(),
    );
  }
});

// In the hosted shell every PC has a worker of its own, scoped to `/s/<server_id>/`
// (apps/web/bridge/lib/shellMode.ts), with its own subscription: only that PC pushes to it, and
// only that PC's windows are this worker's to tell or to open.

function shellServerId() {
  const scope = self.registration && self.registration.scope;
  const match = scope ? /^\/s\/([0-9a-f]{32})\/$/.exec(new URL(scope).pathname) : null;
  return match ? match[1] : null;
}

/** A window of this worker's PC: in the hosted shell the origin's other windows are other PCs'. */
function ofThisPc(url) {
  try {
    const { pathname } = new URL(url);
    return shellServerId() === null ? SCREEN.test(pathname) : pathname.startsWith(`/s/${shellServerId()}/`);
  } catch { return false; }
}

// The tag replaces the pane's last alert everywhere but iOS, whose webpushd files each one
// under an id of its own (WebKit bugs 258922, 319860): the pane's earlier alerts are closed by
// hand. Their alert_ids are noted before showing, so an alert shown meanwhile (another push for
// the pane) is never closed, and the handles are listed again after showing: where the tag did
// replace, an old handle names the new alert. iOS refuses close() for 30 s after showing, so a
// quicker repeat waits for the next alert. A failed listing closes nothing.
async function earlierAlerts(tag) {
  try {
    return new Set((await self.registration.getNotifications({ tag })).map((alert) => alert.data?.alert_id));
  } catch {
    return new Set();
  }
}

async function closeEarlierAlerts(tag, earlier) {
  if (earlier.size === 0) return;
  try {
    for (const alert of await self.registration.getNotifications({ tag })) {
      if (earlier.has(alert.data?.alert_id)) alert.close();
    }
  } catch {
  }
}

// Answer buttons (#2916): an alert for a question the server found answerable whole (apps/host/services/notify/push-payload.ts
// promptActions) carries its options as buttons. A tap answers through POST /api/pane/prompt/answer
// with the prompt's id, so the server's own check decides: a prompt that changed or was answered on
// another device takes nothing, and a new alert says so; its tap opens the pane. Only the worker a
// PC's own server serves shows them: the hosted shell's worker cannot reach its PC (only a window
// holds the relay channel). Where a platform shows no buttons (iOS), the alert is as it was.
function answerButtons(payload) {
  if (shellServerId() !== null || typeof payload.prompt_id !== "string" || !payload.pane_id || (payload.machine_id || "local") !== "local") return null;
  if (!Array.isArray(payload.actions)) return null;
  const answers = payload.actions.slice(0, 2).filter((action) => Number.isInteger(action?.option_index) && typeof action.label === "string" && action.label !== "");
  return answers.length > 0 ? answers : null;
}

async function answerFromAlert(data, index) {
  const answer = data.actions[index];
  if (!answer) return;
  let body;
  try {
    const response = await self.fetch("/api/pane/prompt/answer", {
      method: "POST",
      headers: { "content-type": "application/json", "x-herdr-machine": "1" },
      body: JSON.stringify({ pane_id: data.pane_id, prompt_id: data.prompt_id, option_index: answer.option_index }),
    });
    if (response.ok) return;
    body = response.status === 409 ? "This question changed or was already answered. Tap to open it." : "The answer may not have gone through. Tap to open the question.";
  } catch {
    body = "The answer may not have gone through. Tap to open the question.";
  }
  try {
    if ((await self.registration.getNotifications({ tag: data.tag })).length > 0) return;
  } catch {
  }
  const latest = latestAlerts.get(data.tag);
  if (latest !== undefined && latest !== data.alert_id) return;
  await self.registration.showNotification(data.title, {
    body,
    tag: data.tag,
    data: { pane_id: data.pane_id, machine_id: data.machine_id, workspace_id: data.workspace_id, alert_id: crypto.randomUUID() },
    icon: "/icons/icon-192.png?v=sheep2",
    badge: "/icons/badge-96.png?v=sheep2",
  });
}

const latestAlerts = new Map();

// The new screens' part of this worker (apps/web/client/sw.js, which scripts/service-worker-build.ts puts behind this one)
// shows and opens the alerts they send, which alone have a mark.
const ofNewScreens = (alert) => typeof alert?.mark === "string";
/** Whether the new screens were the last to subscribe this device: their part tells the PC its new address then. */
const newScreensAlert = async () => (await (await self.caches?.open("ovis-next"))?.match("/v1/alerts")) !== undefined;

// Every push shows a notification: Safari revokes a subscription whose pushes stay silent.
self.addEventListener("push", (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch (err) {
    payload = { body: event.data ? event.data.text() : "" };
  }
  if (ofNewScreens(payload)) return;
  const tag = payload.tag || "herdr";
  const alertId = crypto.randomUUID();
  latestAlerts.set(tag, alertId);
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const watching = windows.some((client) => client.visibilityState === "visible" && ofThisPc(client.url));
      const earlier = await earlierAlerts(tag);
      const answers = answerButtons(payload);
      await self.registration.showNotification(payload.title || "Ovis", {
        body: payload.body || "",
        tag,
        renotify: !watching,
        silent: watching,
        ...(answers ? { actions: answers.map((answer, index) => ({ action: `answer-${index}`, title: answer.label })) } : {}),
        data: {
          pane_id: payload.pane_id || null, machine_id: payload.machine_id || "local", workspace_id: payload.workspace_id || null, alert_id: alertId,
          ...(payload.kind ? { kind: payload.kind } : {}),
          ...(answers ? { prompt_id: payload.prompt_id, actions: answers, title: payload.title || "Ovis", tag } : {}),
        },
        icon: "/icons/icon-192.png?v=sheep2",
        // Android's status bar and small icon: white on transparent, or Chrome's bell
        badge: "/icons/badge-96.png?v=sheep2",
      });
      await closeEarlierAlerts(tag, earlier);
    })(),
  );
});

function isAppWindow(url) {
  let parsed;
  try { parsed = new URL(url); } catch { return false; }
  const path = parsed.pathname;
  if (path.startsWith("/api/") || path === "/ws") return false;
  const last = path.slice(path.lastIndexOf("/") + 1);
  if (last.includes(".") && last !== "index.html") return false;
  const query = shellServerId() !== null && parsed.search.length <= 1 && parsed.hash.length > 1 ? new URLSearchParams(parsed.hash.slice(1)) : parsed.searchParams;
  return (query.get("read") ?? "").trim() === "";
}

let latestNotificationClick = 0;
let latestNotificationSelection = null;
self.addEventListener("notificationclick", (event) => {
  if (ofNewScreens(event.notification.data)) return;
  event.notification.close();
  const button = /^answer-(\d)$/.exec(event.action || "");
  if (button && event.notification.data?.prompt_id) {
    event.waitUntil(answerFromAlert(event.notification.data, Number(button[1])));
    return;
  }
  const click = ++latestNotificationClick;
  const paneId = event.notification.data ? event.notification.data.pane_id : null;
  const machineId = event.notification.data?.machine_id || "local";
  const workspaceId = event.notification.data?.workspace_id || null;
  const selection = paneId ? { type: "select-pane", pane_id: paneId, machine_id: machineId, view: "chat", ...(workspaceId ? { workspace_id: workspaceId } : {}) } : null;
  latestNotificationSelection = selection;
  // a tapped pane alert, for the daily anonymous usage counts (apps/host/services/telemetry.ts): posted only when
  // the server says the counts are on and their notice was shown, so nothing tells it of a tap while
  // they are off; a refusal (signed out, an older server) changes nothing
  if (paneId && typeof self.fetch === "function") {
    event.waitUntil((async () => {
      const status = await self.fetch("/api/telemetry", { cache: "no-store" });
      if (!status.ok) return;
      const counts = await status.json();
      if (counts?.enabled !== true || counts.blocked_by_env !== false || counts.notice_seen !== true) return;
      await self.fetch("/api/telemetry", {
        method: "POST",
        headers: { "content-type": "application/json", "x-herdr-update": "1" },
        body: JSON.stringify({ alert_opened: true }),
      });
    })().catch(() => {}));
  }
  event.waitUntil(
    (async () => {
      // only an app window handles the selection: focusing a reader tab would swallow the tap
      const windows = (await self.clients.matchAll({ type: "window", includeUncontrolled: true }))
        .filter((client) => isAppWindow(client.url) && ofThisPc(client.url));
      if (click !== latestNotificationClick) return;
      // the app's own path: the PC's scope in the hosted shell, whose host never hears which pane:
      // there the pane rides in the fragment (src/lib/pageQuery.ts)
      const home = shellServerId() === null ? "/" : `/s/${shellServerId()}/`;
      const url = paneId ? `${home}${shellServerId() === null ? "?" : "#"}machine=${encodeURIComponent(machineId)}${workspaceId ? `&ws=${encodeURIComponent(workspaceId)}` : ""}&pane=${encodeURIComponent(paneId)}&view=chat` : home;
      const selectLatest = (client) => { if (client && latestNotificationSelection) client.postMessage(latestNotificationSelection); };
      const open = async () => {
        selectLatest(await self.clients.openWindow(url));
      };
      const target = windows.find((client) => client.focused) || windows[0];
      if (target) {
        const select = () => { if (selection) target.postMessage(selection); };
        // Name the pane before focus(): a focus() that iOS refuses or resolves late must not
        // swallow it. A page frozen in the background may need the selection again
        // once its focus completes.
        select();
        try {
          await target.focus();
        } catch (err) {
          if (click === latestNotificationClick) await open();
          return;
        }
        selectLatest(target);
        return;
      }
      await open();
    })(),
  );
});

function openRelayDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("ovis-relay", 2);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains("devices")) db.createObjectStore("devices", { keyPath: "server_id" });
      if (!db.objectStoreNames.contains("pending-push")) db.createObjectStore("pending-push", { keyPath: "server_id" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** `change` reads the kept row and may write the store; resolves to what it returned once the write is on disk. */
async function withPendingPush(serverId, change) {
  const db = await openRelayDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction("pending-push", "readwrite");
      const store = tx.objectStore("pending-push");
      const request = store.get(serverId);
      let answer;
      request.onsuccess = () => { answer = change(request.result, store); };
      tx.oncomplete = () => resolve(answer);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

/** Newest first. The PC may have taken a kept one and its answer been lost, so either can be the one it knows. */
const replacedBy = (endpoint, earlier) => (endpoint ? [endpoint, ...earlier] : []);

function keepPendingPush(serverId, subscription, oldEndpoint) {
  return withPendingPush(serverId, (held, store) => {
    const again = held && held.subscription.endpoint === oldEndpoint;
    const row = {
      server_id: serverId, subscription, old_endpoint: again ? held.old_endpoint : oldEndpoint,
      ...(serverId === OWN_PC ? { replaces: replacedBy(oldEndpoint, again ? held.replaces : []) } : {}),
    };
    store.put(row);
    return row;
  });
}

// The worker a PC's own server serves tells that server itself. While the PC is off the new subscription is kept
// under this name, and tried again: a few times while the browser lets this worker live, then by Background Sync
// where there is one (Chrome). Elsewhere the app's next start registers it.
const OWN_PC = "own";
const HAND_OVER_AGAIN_MS = [5_000, 20_000, 60_000];
const HAND_OVER_SYNC = "ovis-push-subscription";
const NOT_TAKEN = "the PC did not take the new push subscription";

/** Whether nothing is left to tell. Only the PC takes (204) or refuses (4xx) it: with no answer, or one from what stands before the PC, it is tried again. */
async function handOver(row) {
  // each is told apart, as the PC takes one at a time; one it does not know changes nothing
  for (const replaces of row.replaces.length > 0 ? row.replaces : [undefined]) {
    const live = await self.registration.pushManager.getSubscription();
    // alerts were turned off, or the browser replaced it again, since it was kept
    if (!live || live.endpoint !== row.subscription.endpoint) break;
    let status = 0;
    try {
      status = (await fetch("/api/push/subscribe", {
        method: "POST", redirect: "error", headers: { "content-type": "application/json" },
        body: JSON.stringify({ subscription: row.subscription, ...(replaces ? { replaces } : {}) }),
      })).status;
    } catch {
    }
    if (status !== 204 && (status < 400 || status >= 500)) return false;
    if (status !== 204) {
      console.warn(`${NOT_TAKEN}: ${status}`);
      break;
    }
  }
  await withPendingPush(OWN_PC, (held, store) => { if (held && held.subscription.endpoint === row.subscription.endpoint) store.delete(OWN_PC); }).catch(() => undefined);
  return true;
}

self.addEventListener("sync", (event) => {
  if (event.tag !== HAND_OVER_SYNC || shellServerId() !== null) return;
  event.waitUntil((async () => {
    if (await newScreensAlert()) return;
    const row = await withPendingPush(OWN_PC, (held) => held);
    // the browser tries a sync that failed again, later each time
    if (row && !(await handOver(row))) throw new Error(NOT_TAKEN);
  })());
});

// The browser rotated the subscription (Firefox does; Chrome rarely): hand the server
// the new endpoint and drop the old one, or pushes stop until the app is next opened.
self.addEventListener("pushsubscriptionchange", (event) => {
  const serverId = shellServerId();
  if (serverId !== null) {
    event.waitUntil(
      (async () => {
        const previous = event.oldSubscription;
        let fresh = event.newSubscription;
        if (!fresh && previous && previous.options.applicationServerKey) {
          fresh = await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: previous.options.applicationServerKey });
        }
        if (!fresh) return;
        await keepPendingPush(serverId, fresh.toJSON(), previous ? previous.endpoint : null);
        const windows = (await self.clients.matchAll({ type: "window", includeUncontrolled: true }))
          .filter((client) => isAppWindow(client.url) && ofThisPc(client.url));
        for (const client of windows) client.postMessage({ type: "push-subscription-change" });
      })(),
    );
    return;
  }
  event.waitUntil(
    (async () => {
      if (await newScreensAlert()) return;
      const previous = event.oldSubscription;
      let fresh = event.newSubscription;
      if (!fresh) {
        const key = previous && previous.options.applicationServerKey
          ? previous.options.applicationServerKey
          : (await (await fetch("/api/push")).json()).public_key;
        fresh = await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
      }
      const old = previous ? previous.endpoint : null;
      const row = await keepPendingPush(OWN_PC, fresh.toJSON(), old).catch(() => ({ subscription: fresh.toJSON(), replaces: replacedBy(old, []) }));
      if (await handOver(row)) return;
      await self.registration.sync?.register(HAND_OVER_SYNC).catch(() => undefined);
      for (const wait of HAND_OVER_AGAIN_MS) {
        await new Promise((resolve) => setTimeout(resolve, wait));
        if (await handOver(row)) return;
      }
      throw new Error(NOT_TAKEN);
    })(),
  );
});
