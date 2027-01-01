import { renderInkGroupToPngDataUrl, renderSketchToPngDataUrl } from "open-board/web";
import type { InkGroupWidget, SketchWidget } from "../shared/types";

export function renderDrawingToPngDataUrl(
  widget: InkGroupWidget | SketchWidget,
): string {
  if (widget.type === "ink-group") {
    return renderInkGroupToPngDataUrl(
      widget.data.strokes,
      widget.layout.w,
      widget.layout.h,
      "light",
    );
  }
  return renderSketchToPngDataUrl(widget.data.strokes, {
    width: 960,
    height: 640,
    background: widget.data.background ?? "paper",
    theme: "light",
  });
}
