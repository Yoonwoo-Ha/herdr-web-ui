import "../client/old.ts";
import type { Way } from "../client/way.ts";
import { destination, ScriptedPc } from "../ways/server.ts";
import { makePcs, shell, words } from "./story.ts";
import { socket } from "./socket.ts";

const pcs = makePcs();
// Only a language may travel from the old address into links. Pane names stay behind the hash.
const entry = (language: string) => `${location.pathname}?lang=${language}`;
const home = entry(words.lang) + "#";
history.replaceState(history.state, "", entry(words.lang) + location.hash);
const reloadLanguage = (language: string): void => { location.replace(entry(language) + location.hash); };
const way: Way = {
  home, reloadLanguage, served: false, page: null, drawsIn: "about:blank",
  today: () => home + "/",
  download: async () => "failed",
  async address(url, signal) {
    const response = await way.fetch(url, { signal });
    if (!response.ok) throw new Error("No such demo file");
    const blob = await response.blob();
    if (signal.aborted) throw signal.reason;
    const address = URL.createObjectURL(blob);
    signal.addEventListener("abort", () => URL.revokeObjectURL(address), { once: true });
    return address;
  },
  async fetch(url, init) {
    const request = new Request(new URL(url, "https://demo.invalid"), init);
    if (request.signal.aborted) throw request.signal.reason ?? new DOMException("Aborted", "AbortError");
    const { pathname, searchParams } = new URL(request.url), { other, path } = destination(pathname);
    const pc = pcs.get(other ?? "");
    if (!path) {
      // Only preferences can be changed on these PCs. No pairing, sign-in, updates or telemetry.
      if (request.method !== "GET" && !pathname.endsWith("/api/preferences")) return new Response(null, { status: 403 });
      return await ScriptedPc.api(request, () => pcs) ?? new Response(null, { status: 404 });
    }
    if (!pc || path === "/v1/counts") return new Response(null, { status: 404 });
    return pc.fetch(request, path, searchParams, pcs);
  },
  openSocket(url) {
    const { pathname, searchParams } = new URL(url, "https://demo.invalid"), { other, looksAt, what } = destination(pathname);
    const pc = pcs.get(other ?? "");
    // Events come over fetch. No browser on a remote PC can be opened here.
    if (!pc || !looksAt || what !== "terminal") throw new Error("No such demo terminal");
    return socket(shell(pc.terminal(decodeURIComponent(looksAt))), searchParams);
  },
};
Object.assign(window, { ovisWay: way });

const bar = document.getElementById("demo")!, select = bar.querySelector("select")!;
bar.querySelector("b")!.textContent = words.demo;
bar.querySelector("span")!.textContent = words.notice;
bar.querySelector("small")!.textContent = words.short;
select.value = words.lang;
select.setAttribute("aria-label", words.language);
select.onchange = () => reloadLanguage(select.value);
const app = (window as { Capacitor?: { nativePromise(plugin: string, method: string, args: object): Promise<void> } }).Capacitor;
if (app) {
  const leave = bar.querySelector("button")!;
  leave.hidden = false;
  leave.textContent = words.leave;
  leave.onclick = () => { void app.nativePromise("HerdrShell", "disconnect", {}); };
} else {
  const install = bar.querySelector("a")!;
  install.hidden = false;
  install.textContent = words.install;
}
