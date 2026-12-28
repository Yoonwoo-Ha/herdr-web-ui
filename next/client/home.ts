/** The app of an iPhone's or iPad's home screen: it draws no menu for a link that a finger rests on. */
export const ON_HOME = (navigator as { standalone?: boolean }).standalone === true;
/** The app that somebody installed from a browser, or that on a Mac: another tab of Ovis would be another window of it. */
export const inOwnWindow = (): boolean => /\bOvisMac\//.test(navigator.userAgent) || ["standalone", "minimal-ui", "window-controls-overlay", "tabbed", "unframed"].some((mode) => matchMedia(`(display-mode: ${mode})`).matches);
