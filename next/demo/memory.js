// Runs before early.js, which reads preferences before the client or its Way starts.
// Never import drafts, messages or settings from another page on the site's or phone app's origin.
(() => {
  // iOS 15 and earlier Android WebViews lack the static JSON constructor used by scripted PCs.
  if (!("json" in Response)) Response.json = (value, init) => {
    const headers = new Headers(init?.headers);
    if (!headers.has("content-type")) headers.set("content-type", "application/json");
    return new Response(JSON.stringify(value), { ...init, headers });
  };
  const memory = () => Object.create({
    getItem(key) { return this[key] ?? null; },
    setItem(key, value) { this[key] = String(value); },
    removeItem(key) { delete this[key]; },
  });
  Object.defineProperties(window, {
    localStorage: { value: memory() }, sessionStorage: { value: memory() }, indexedDB: { value: undefined },
  });
  delete window.BroadcastChannel;
  addEventListener("storage", (event) => event.stopImmediatePropagation(), true);
  Object.defineProperties(navigator, {
    setAppBadge: { value: undefined }, clearAppBadge: { value: undefined }, serviceWorker: { value: undefined },
  });
  const requested = new URLSearchParams(location.search).get("lang");
  const language = /^(en|ko|ja|zh)$/.test(requested) ? requested : /(?:^|,)(en|ko|ja|zh)\b/i.exec(String(navigator.languages))?.[1].toLowerCase() ?? "en";
  localStorage.setItem("ovis:settings", JSON.stringify({ language, defaultView: "chat" }));
  localStorage.setItem("ovis:install-hint-dismissed", "1");
  document.documentElement.dataset.demo = language;
  addEventListener("pageshow", (event) => { if (event.persisted) location.reload(); });
})();
