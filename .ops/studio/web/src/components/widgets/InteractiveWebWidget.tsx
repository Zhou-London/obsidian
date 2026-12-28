import { useEffect, useRef } from "react";
import type { InteractiveWebWidget as InteractiveWebWidgetType } from "@shared/types";

interface InteractiveWebWidgetProps {
  widget: InteractiveWebWidgetType;
  isInteractingBoard: boolean;
  onTelemetry: (widgetId: string, state: Record<string, unknown>) => void;
  onRequestExitFullscreen?: () => void;
}

export function InteractiveWebWidget({
  widget,
  isInteractingBoard,
  onTelemetry,
  onRequestExitFullscreen,
}: InteractiveWebWidgetProps) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const onTelemetryRef = useRef(onTelemetry);
  onTelemetryRef.current = onTelemetry;
  const onRequestExitFullscreenRef = useRef(onRequestExitFullscreen);
  onRequestExitFullscreenRef.current = onRequestExitFullscreen;

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (!iframeRef.current || event.source !== iframeRef.current.contentWindow) {
        return;
      }
      const raw = event.data;
      if (!raw || typeof raw !== "object") return;

      const payload = raw as Record<string, unknown>;
      if (payload.type === "studio:escape") {
        onRequestExitFullscreenRef.current?.();
        return;
      }
      if (
        (payload.type === "studio:telemetry" || payload.type === "studio_telemetry") &&
        payload.state &&
        typeof payload.state === "object"
      ) {
        onTelemetryRef.current(widget.id, payload.state as Record<string, unknown>);
      } else if (payload.type === "telemetry" && payload.payload && typeof payload.payload === "object") {
        onTelemetryRef.current(widget.id, payload.payload as Record<string, unknown>);
      } else if (
        typeof payload.type === "string" &&
        payload.type.startsWith("studio") &&
        Object.keys(payload).length > 1
      ) {
        const { type: _ignoredType, ...rest } = payload;
        onTelemetryRef.current(widget.id, rest);
      }
    };

    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [widget.id]);

  const cacheBustedUrl = widget.data.htmlUrl.includes("?")
    ? `${widget.data.htmlUrl}&v=${widget.data.version}`
    : `${widget.data.htmlUrl}?v=${widget.data.version}`;

  return (
    <div className="flex-1 min-h-0 flex flex-col relative">
      <div className="flex-1 min-h-0 relative">
        <iframe
          ref={iframeRef}
          title={widget.title}
          src={cacheBustedUrl}
          sandbox="allow-scripts"
          className="w-full h-full border-0 block bg-[var(--surface)]"
        />
        {isInteractingBoard ? (
          <div
            aria-hidden="true"
            className="absolute inset-0 z-10 bg-transparent"
          />
        ) : null}
      </div>

      {widget.data.telemetryUpdatedAt ? (
        <div className="shrink-0 px-4 py-2 border-t border-[var(--separator)] bg-[var(--surface-secondary)] flex items-center justify-between gap-2 text-xs text-[var(--muted)]">
          <span>实验状态已同步给教练</span>
          <span className="font-mono tabular-nums">v{widget.data.version}</span>
        </div>
      ) : null}
    </div>
  );
}
