/**
 * An app of an iPad's home screen that stands in a window has the buttons of that window over its top left corner, since
 * iPadOS 26, and nothing tells the page. It is one when it is narrower than the screen; that Safari knows anchors tells
 * the version. The buttons keep their size at any zoom of the page.
 */
/** The smallest iPad is 744 points on its short side; an iPhone home-screen app never has window controls. */
const IPAD_SHORT = 744;
const view = window.visualViewport, alone = matchMedia("(display-mode: standalone)");
if (view && CSS.supports("anchor-name: --a")) {
  const fit = (): void => {
    const short = Math.min(screen.width, screen.height), upright = screen.orientation?.type.startsWith("portrait") ?? innerHeight > innerWidth;
    const across = (upright ? Math.min : Math.max)(screen.width, screen.height);
    const inWindow = alone.matches && short >= IPAD_SHORT && view.width * view.scale < across - Math.max(1, view.scale) - 1;
    if (inWindow) document.documentElement.style.setProperty("--top", `${Math.ceil(36 / view.scale)}px`); else document.documentElement.style.removeProperty("--top");
  };
  view.addEventListener("resize", fit);
  // iOS sends visualViewport resize before screen.orientation change when rotating back to portrait
  screen.orientation?.addEventListener("change", fit);
  window.addEventListener("resize", fit);
  fit();
}
export {};
