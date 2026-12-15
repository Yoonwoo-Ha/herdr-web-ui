import { useT } from "../lib/i18n.ts";
import { filePanel } from "../lib/panelWidth.ts";
import { usePanelResize, type ResizerProps } from "../lib/usePanelResize.ts";
import "./FilePanelResizer.css";

export function FilePanelResizer(props: ResizerProps) {
  const t = useT();
  const { dragging, handle } = usePanelResize(filePanel, props);

  return (
    <div
      {...handle}
      className={`file-panel-resizer${dragging ? " is-dragging" : ""}`}
      aria-label={t("Resize file panel")}
      title={t("Drag to resize · double-click to reset")}
    />
  );
}
