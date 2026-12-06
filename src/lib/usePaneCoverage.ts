import { useEffect, useState } from "react";
import { PANE_COVER_SELECTOR, paneCovered, paneContentPresented } from "./panePresentation.ts";

// Nodes whose arrival or removal can change what update() reads. A streamed reply adds and
// removes many other nodes on every delta; those must not cost three document-wide scans.
const COVERAGE_NODES = `${PANE_COVER_SELECTOR},.web-panel-popup,[data-pane-content],[data-pane-content-error]`;
const touchesCoverage = (nodes: NodeList): boolean => [...nodes].some((node) =>
  node instanceof Element && (node.matches(COVERAGE_NODES) || node.querySelector(COVERAGE_NODES) !== null));

export function usePaneCoverage({ contentKey }: { contentKey: string | undefined }) {
  const [dialogCover, setDialogCover] = useState(false);
  const [webDialogCover, setWebDialogCover] = useState(false);
  const [contentReady, setContentReady] = useState(false);
  useEffect(() => {
    const update = () => {
      setDialogCover(paneCovered());
      setWebDialogCover(paneCovered(".web-panel-popup", '[role="dialog"],[role="alertdialog"],dialog[open]'));
      setContentReady(paneContentPresented(contentKey));
    };
    const observer = new MutationObserver((records) => {
      if (records.some((record) => record.type === "attributes" || touchesCoverage(record.addedNodes) || touchesCoverage(record.removedNodes))) update();
    });
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["open", "role", "aria-modal", "data-pane-content", "hidden", "inert", "aria-hidden", "class"] });
    update();
    return () => observer.disconnect();
  }, [contentKey]);
  return { dialogCover, webDialogCover, contentReady };
}
