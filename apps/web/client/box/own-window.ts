/** The app that somebody installed from a browser, or the desktop app: another tab of Ovis would be another window of it. */
export const inOwnWindow = (): boolean => /\bOvis(?:Mac|App)\//.test(navigator.userAgent) || ["standalone", "minimal-ui", "window-controls-overlay", "tabbed", "unframed"].some((mode) => matchMedia(`(display-mode: ${mode})`).matches);
