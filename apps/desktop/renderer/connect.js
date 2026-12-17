// every word of this screen comes from main, in the app's language (main.ts ScreenWords, text.ts); the page's own are
// English until the first status arrives
const desktop = window.ovisDesktop;
let detailsOpen = false;
let lastStatus = null;

function show(status) {
  lastStatus = status;
  const words = status.words;
  const state = (name) => name === "waiting" ? "" : words.states[name];
  document.documentElement.lang = words.lang;
  document.getElementById("terminals").textContent = words.terminals;
  document.getElementById("server-name").textContent = words.server;
  const server = status.core === "ok" ? status.server : "waiting";
  document.getElementById("core").dataset.state = status.core;
  document.getElementById("core-state").textContent = state(status.core);
  document.getElementById("server").dataset.state = server;
  document.getElementById("server-state").textContent = state(server);
  document.getElementById("hc-version").textContent = status.versions ? `herdr-core ${status.versions.hc}` : "";
  const failed = status.core === "failed" || status.server === "failed" || status.server === "stopped";
  document.getElementById("title").textContent = failed
    ? (status.server === "stopped" ? words.stopped : words.failed)
    : status.server === "ok" ? words.opening : words.starting;
  // the failure as main coded it (startFailure.ts): its sentence, its one action, and behind Details the raw words
  const failure = failed ? status.failure ?? null : null;
  if (failure === null) detailsOpen = false;
  const sentence = document.getElementById("sentence");
  sentence.textContent = failure?.sentence ?? "";
  sentence.hidden = failure === null;
  const action = document.getElementById("action");
  action.textContent = failure?.label ?? "";
  action.hidden = failure === null;
  // a busy port's holder, offered to be quit beside Try again; main asks before it quits it
  const quit = document.getElementById("quit");
  quit.textContent = failure?.quit?.label ?? "";
  quit.hidden = !failure?.quit;
  const details = document.getElementById("details");
  details.textContent = failure?.details ?? "";
  details.hidden = failure === null;
  details.setAttribute?.("aria-expanded", String(detailsOpen));
  const detail = document.getElementById("detail");
  detail.textContent = status.detail;
  detail.hidden = failure === null || !detailsOpen || status.detail === "";
  const retry = document.getElementById("retry");
  retry.textContent = failure?.retry ?? "";
  retry.hidden = failure === null || !detailsOpen || failure.action === "retry";
  const logs = document.getElementById("logs");
  logs.textContent = failure?.logs ?? "";
  logs.hidden = failure === null || !detailsOpen || failure.action === "open-logs";
}

function showUpdate(update) {
  document.getElementById("update").hidden = update === null;
  if (update === null) return;
  document.getElementById("update-text").textContent = update.text;
  document.getElementById("update-install").textContent = update.action;
}

// each click says what it showed: main runs it only while its own status still offers exactly that (startFailure.ts requestedAction)
document.getElementById("action").addEventListener("click", () => {
  const failure = lastStatus?.failure;
  if (failure) desktop.act({ action: failure.action });
});
document.getElementById("quit").addEventListener("click", () => {
  const offered = lastStatus?.failure?.quit;
  if (offered) desktop.act({ action: "free-port", pid: offered.pid });
});
document.getElementById("details").addEventListener("click", () => {
  detailsOpen = !detailsOpen;
  if (lastStatus) show(lastStatus);
});
document.getElementById("retry").addEventListener("click", () => desktop.retry());
document.getElementById("logs").addEventListener("click", () => desktop.showLogs());
desktop.onStatus(show);
void desktop.status().then(show);

const install = document.getElementById("update-install");
install.addEventListener("click", () => {
  // answered when Ovis keeps running (a .deb's password prompt cancelled), so it may be pressed again; also when a
  // .deb installed, a moment before Ovis quits
  install.disabled = true;
  const again = () => { install.disabled = false; };
  window.ovisUpdate.install().then(again, again);
});
let updateTold = false;
window.ovisUpdate.onChange((update) => {
  updateTold = true;
  showUpdate(update);
});
void window.ovisUpdate.current().then((update) => {
  if (!updateTold) showUpdate(update);
});
