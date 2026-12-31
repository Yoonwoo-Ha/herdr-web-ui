/** Draws the app's own page (renderer/start.html): what comes before there is a page of Ovis to show. */
import { STEPS } from "../../cli/setup/steps.ts";
import type { Press, Shown, StartBridge } from "./view.ts";
import { wordsIn } from "./words.ts";

const bridge = (globalThis as unknown as { ovisStart: StartBridge }).ovisStart, page = document.getElementById("page")!;

function make<K extends keyof HTMLElementTagNameMap>(tag: K, given: Partial<HTMLElementTagNameMap[K]> & { className?: string }, ...inside: (Node | string | false | null)[]): HTMLElementTagNameMap[K] {
  const made = Object.assign(document.createElement(tag), given);
  made.append(...inside.filter((one): one is Node | string => one !== false && one !== null));
  return made;
}
/** One press is enough: what comes of it is drawn in the place of this. */
const press = (what: Press) => (): void => { for (const button of page.querySelectorAll("button")) button.disabled = true; bridge.press(what); };
const button = (label: string, what: Press, className = ""): HTMLButtonElement => make("button", { type: "button", className, textContent: label, onclick: press(what) });
const choice = (name: string, note: string, onclick: () => void): HTMLButtonElement => make("button", { type: "button", className: "choice", onclick }, make("b", {}, name), make("small", {}, note));
const sheep = (): HTMLImageElement => make("img", { className: "sheep", src: "../out/sheep.png", alt: "", width: 56, height: 56 });

function draw({ language, view }: Shown): void {
  const words = wordsIn(language).start;
  document.documentElement.lang = language;
  switch (view.is) {
    case "opening": page.replaceChildren(make("p", { className: "opens", role: "status" }, words.opening)); return;
    case "where": {
      const counts = make("input", { type: "checkbox", checked: true });
      page.replaceChildren(sheep(), make("h1", {}, words.where),
        ...view.here ? [choice(words.here, words.hereNote, () => press({ press: "here", counts: counts.checked })())] : [make("p", { className: "note" }, words.carriesNone)],
        choice(words.elsewhere, words.elsewhereNote, press({ press: "elsewhere" })),
        make("div", { className: "row" }, view.here && make("label", {}, counts, words.counts), make("a", { href: "https://ovis.sh/privacy", target: "_blank" }, words.privacy)));
      break;
    }
    case "which":
      page.replaceChildren(sheep(), make("h1", {}, words.which), make("p", { className: "note" }, words.whichNote),
        choice(words.ofApp, words.has(view.app), press({ press: "keep", which: "app" })),
        choice(words.installed, [view.installed.version && words.version(view.installed.version), words.has(view.installed)].filter(Boolean).join(" · "), press({ press: "keep", which: "installed" })));
      break;
    case "works": {
      const now = view.step === null ? -1 : STEPS.indexOf(view.step);
      page.replaceChildren(sheep(), make("h1", { role: "status" }, words[view.at]), make("ul", {}, ...STEPS.map((step, i) => make("li", { className: i < now ? "is" : i === now ? "now" : "" }, words.steps[step]))));
      return;
    }
    case "ready":
      page.replaceChildren(sheep(), make("h1", {}, words.ready), make("ul", {}, make("li", { className: "is" }, words.isOn), make("li", { className: view.signIn === null ? "is" : "not", title: view.signIn ?? "" }, view.signIn === null ? words.atSignIn : words.notAtSignIn)),
        make("div", { className: "acts" }, button(words.phone, { press: "begin", phone: true }), button(words.begin, { press: "begin", phone: false }, "first")));
      break;
    case "moved":
      page.replaceChildren(sheep(), make("h1", {}, words.moved), make("ul", {}, ...([view.account && words.kept.account, view.devices && words.kept.devices, words.kept.settings, words.kept.terminals] as const).flatMap((kept) => kept ? [make("li", { className: "is" }, kept)] : [])),
        make("div", { className: "acts" }, button(words.begin, { press: "begin", phone: false }, "first")));
      break;
    case "failed":
      page.replaceChildren(sheep(), make("h1", { role: "alert" }, words[view.of]), view.coreOld ? make("p", {}, words.coreOld(view.coreOld)) : make("pre", { tabIndex: 0 }, view.why),
        make("div", { className: "acts" }, make("button", { type: "button", textContent: words.log, onclick: () => bridge.press({ press: "log" }) }), button(words.again, { press: "again" }, "first")));
      break;
  }
  // the keys begin at what most people press
  (page.querySelector<HTMLElement>(".first") ?? page.querySelector<HTMLElement>(".choice"))?.focus({ preventScroll: true, focusVisible: false } as FocusOptions);
}
bridge.onView(draw);
