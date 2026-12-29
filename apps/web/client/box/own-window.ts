/** The app that somebody installed from a browser, or that on a Mac: another tab of Ovis would be another window of it. */
export const inOwnWindow = (): boolean => /\bOvisMac\//.test(navigator.userAgent) || ["standalone", "minimal-ui", "window-controls-overlay", "tabbed", "unframed"].some((mode) => matchMedia(`(display-mode: ${mode})`).matches);
