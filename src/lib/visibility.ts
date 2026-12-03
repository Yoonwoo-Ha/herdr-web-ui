import { useEffect, useState } from "react";

/**
 * A hidden tab, a minimized window or a phone app in the
 * background reads "hidden": polls pause then and pick up at once on return.
 * `keepMs`: the page still counts as shown that long after it hides, so what it holds open outlasts a short trip to
 * another app (a Mac window covered by another app's reads hidden too).
 */
export function usePageVisible(keepMs = 0): boolean {
  const [visible, setVisible] = useState(() => typeof document === "undefined" || document.visibilityState !== "hidden");
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const update = (): void => {
      clearTimeout(timer);
      if (document.visibilityState !== "hidden") setVisible(true);
      else if (keepMs <= 0) setVisible(false);
      else timer = setTimeout(() => setVisible(false), keepMs);
    };
    document.addEventListener("visibilitychange", update);
    return () => { clearTimeout(timer); document.removeEventListener("visibilitychange", update); };
  }, [keepMs]);
  return visible;
}
