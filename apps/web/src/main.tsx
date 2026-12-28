// first: every module below may call a built-in older browsers lack (next/bridge/lib/builtins.ts)
import "../../../next/bridge/lib/builtins.ts";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

// tailwind.css first so `@layer theme, base, legacy, components, utilities;` leads the bundled CSS,
// then the faces the tokens name, then styles.css before any component: it holds the primitives
// (.btn, .input, .menu…) that component stylesheets override, and Vite emits CSS in import order
import "./tailwind.css";
import "./fonts/fonts.css";
import "./styles.css";
import { App } from "./App.tsx";
import { AppCrash, CrashProbe } from "./components/AppCrash.tsx";
import { LazySurface } from "./components/LazySurface.tsx";
import { loadChatView } from "./components/chatViewLoader.ts";
import { SettingsDialog } from "./components/lazySurfaces.ts";
import { RenderBoundary } from "./components/RenderBoundary.tsx";
import { SignInReturn } from "./components/SignInReturn.tsx";
import { browserOtherPcs } from "./lib/account/browserPcs.ts";
import { installOtherPcs, routedTransport } from "./lib/relay/otherPcs.ts";
import { nativeTransport, setTransport } from "../../../next/bridge/lib/transport.ts";
import { CALLBACK_PATH, takeReturn } from "../../../next/bridge/lib/account/ownWindow.ts";
import { readerFromSearch, reloadWhenReaderChanges } from "./lib/fileReader.ts";
import { monoFaceArrived } from "./lib/fontFamily.ts";
import { preloadGhostty } from "../../../packages/terminal/ghostty/vt.ts";
import { lazyComponent } from "./lib/lazyChunk.ts";
import { pageSearch } from "./lib/pageQuery.ts";
import { reloadRestoredAppPage } from "./lib/pageRestore.ts";
import { defaultLens } from "./lib/paneLens.ts";
import { bootRelayShell } from "./lib/relay/boot.ts";
import { loadLanguage, resolveLanguage } from "./lib/i18n.ts";
import { loadRelayShell } from "./lib/relay.ts";
import { loadSettings, mobileTerminalViewport, SettingsProvider, terminalFontSize } from "./lib/settings.ts";
import { DEFAULT_SETTINGS } from "./lib/settings-model.ts";
import { shellMode } from "../../../next/bridge/lib/shellMode.ts";
import { isReportableWindowError } from "./lib/uncaughtErrors.ts";
import "./lib/viewport.ts";
import { watchSheetExits } from "./lib/sheets.ts";
import { startFoldRail } from "./lib/foldRail.ts";

const FileReader = lazyComponent(() => import("./components/FileReader.tsx").then((m) => m.FileReader));

watchSheetExits();
startFoldRail();
reloadRestoredAppPage();

const container = document.getElementById("root");
if (!container) throw new Error("#root is missing from index.html");
const mount: HTMLElement = container;

// the provider's return to a sign-in this PC's own window started (lib/account/ownWindow.ts): read once, then out of the address
const signInReturn = shellMode() !== "relay" && window.location.pathname === CALLBACK_PATH ? takeReturn(window.location, window.history) : null;
const reader = readerFromSearch(pageSearch());
reloadWhenReaderChanges(reader);
function startupSettings() {
  try { return loadSettings(); } catch { return DEFAULT_SETTINGS; }
}
const initialSettings = startupSettings();
const query = new URLSearchParams(pageSearch());
if (signInReturn === null && reader === null && !query.get("settings")) {
  const view = query.get("view");
  const coarse = window.matchMedia?.("(pointer: coarse)").matches === true;
  const openingView = view === "terminal" || view === "chat" ? view : defaultLens(null, initialSettings.defaultView, coarse);
  if (openingView === "chat") {
    loadChatView();
  } else if (openingView === "terminal") {
    void preloadGhostty();
    // Defer terminal font preload past window.load so navigation never blocks if a font fetch is slow.
    const preloadMono = () => { void monoFaceArrived(terminalFontSize(initialSettings, mobileTerminalViewport())); };
    if (document.readyState === "complete") preloadMono();
    else window.addEventListener("load", preloadMono, { once: true });
  }
}

window.addEventListener("error", (event) => {
  if (isReportableWindowError(event.error, event.message)) console.error("Ovis: uncaught error", event.error ?? event.message);
});
window.addEventListener("unhandledrejection", (event) => console.error("Ovis: unhandled rejection", event.reason));

// A render error the parts below do not catch would unmount the whole tree and leave the page
// blank, and an installed web app has no reload button: AppCrash offers one. It sits outside
// SettingsProvider, which may be what threw.
function renderApp(): Root {
  const root = createRoot(mount);
  root.render(
    <StrictMode>
      <RenderBoundary resetKey={null} fallback={(_retry, error) => <AppCrash error={error} />}>
        <CrashProbe region="root" />
        <SettingsProvider>
          {signInReturn !== null ? <SignInReturn params={signInReturn} /> : reader !== null ? <LazySurface mode="page"><FileReader target={reader} /></LazySurface> : <App />}
        </SettingsProvider>
      </RenderBoundary>
    </StrictMode>,
  );
  return root;
}

// the first frame is in the page's language: its dictionary (one chunk) comes before it, fetched again if the
// language changed meanwhile. A chunk that fails or takes longer than this starts the page in English, and
// SettingsProvider switches once the dictionary is in.
const DICTIONARY_WAIT_MS = 3000;
async function loadWantedLanguage(): Promise<void> {
  let language = resolveLanguage(initialSettings.language);
  for (;;) {
    await loadLanguage(language);
    const next = resolveLanguage(startupSettings().language);
    if (next === language) return;
    language = next;
  }
}
const languageReady = new Promise<void>((resolve) => {
  const cap = setTimeout(resolve, DICTIONARY_WAIT_MS);
  void loadWantedLanguage().catch(() => undefined).then(() => { clearTimeout(cap); resolve(); });
});

// the hosted shell (app.ovis.sh) reaches its PC through the relay: it pairs or picks the PC first,
// sets the transport, and only then mounts the app; the build a PC serves has no such meta and
// mounts the app as before. The shell takes its address in at once and draws once its dictionary is in too.
// A surface the address opens is drawn in the first commit, as before it had a chunk of its own. Settings' history entry
// comes before any the app's first effects push (a file preview's); the reader reads the PC while the relay's carrier
// the shell just handed over is still open. A chunk that does not load is told by the surface's own boundary.
const opening = (signInReturn !== null ? null : reader !== null ? FileReader.preload()
  : query.get("settings") ? SettingsDialog.preload() : null)?.catch(() => undefined);
if (shellMode() === "relay") bootRelayShell(mount, renderApp, () => Promise.all([loadRelayShell(), languageReady, opening]).then(([shell]) => shell));
else {
  // Install before the first roster, selection and socket. A browser drives other PCs directly (via account or browser-saved pairings).
  if (signInReturn === null && reader === null) {
    const peers = browserOtherPcs();
    installOtherPcs(peers);
    setTransport(routedTransport(nativeTransport, peers));
  }
  void Promise.all([languageReady, opening]).then(renderApp);
}
