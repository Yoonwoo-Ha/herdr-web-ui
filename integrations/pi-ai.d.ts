/** The one call the pi extension makes into pi's own package, which pi maps when it loads the extension. */
declare module "@earendil-works/pi-ai" {
  export function getSupportedThinkingLevels(model: never): readonly string[];
}
