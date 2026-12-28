import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, Switch, Label } from "@heroui/react";
import { getStroke } from "perfect-freehand";
import {
  Download,
  Eraser,
  Highlighter,
  Pen,
  Redo2,
  Trash2,
  Undo2,
} from "lucide-react";
import type { SketchStroke, SketchTool, SketchWidgetData } from "@shared/types";
import {
  getSvgPathFromStroke,
  renderSketchToPngDataUrl,
  resolveStrokeColor,
} from "@/lib/media";
import { useTheme } from "@/lib/theme";

const VIEWBOX_W = 960;
const VIEWBOX_H = 640;
const PEN_IDLE_MS = 3000;

const INK_PALETTE: { token: string; label: string; cssVar: string }[] = [
  { token: "ink", label: "墨黑", cssVar: "var(--ink-default)" },
  { token: "primary", label: "青绿", cssVar: "var(--ink-primary)" },
  { token: "danger", label: "朱红", cssVar: "var(--ink-danger)" },
  { token: "warning", label: "赭黄", cssVar: "var(--ink-warning)" },
];

interface SketchWidgetProps {
  widgetId: string;
  data: SketchWidgetData;
  observeEnabled?: boolean;
  onChange: (nextData: SketchWidgetData) => void;
  onPenIdle?: (widgetId: string, revision: number, pngBase64: string) => void;
  extraAction?: React.ReactNode;
}

export function SketchWidget({
  widgetId,
  data,
  observeEnabled = false,
  onChange,
  onPenIdle,
  extraAction,
}: SketchWidgetProps) {
  const { resolved: theme } = useTheme();
  const [tool, setTool] = useState<SketchTool>("pen");
  const [colorToken, setColorToken] = useState<string>("ink");
  const [penOnlyMode, setPenOnlyMode] = useState<boolean>(false);
  const [activeStroke, setActiveStroke] = useState<SketchStroke | null>(null);
  const [redoStack, setRedoStack] = useState<SketchStroke[]>([]);

  const svgRef = useRef<SVGSVGElement | null>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const idleTimerRef = useRef<number | null>(null);
  const lastScheduledRevRef = useRef<number>(data.lastObservedRevision ?? 0);

  const strokes = data.strokes;

  // Cancel pending idle timer on unmount
  useEffect(() => {
    return () => {
      if (idleTimerRef.current !== null) {
        window.clearTimeout(idleTimerRef.current);
      }
    };
  }, []);

  // Schedule 3.5s pen-idle observe ONLY when revision strictly increased & observe is on
  const scheduleIdleObserve = useCallback(
    (nextStrokes: SketchStroke[], nextRevision: number) => {
      if (idleTimerRef.current !== null) {
        window.clearTimeout(idleTimerRef.current);
        idleTimerRef.current = null;
      }
      if (!observeEnabled || !onPenIdle) return;
      const baseline = Math.max(data.lastObservedRevision ?? 0, lastScheduledRevRef.current);
      if (nextRevision <= baseline || nextStrokes.length === 0) return;

      idleTimerRef.current = window.setTimeout(() => {
        idleTimerRef.current = null;
        lastScheduledRevRef.current = nextRevision;
        const png = renderSketchToPngDataUrl(nextStrokes, {
          width: VIEWBOX_W,
          height: VIEWBOX_H,
          background: data.background ?? "paper",
          theme: "light",
        });
        if (png) {
          onPenIdle(widgetId, nextRevision, png);
        }
      }, PEN_IDLE_MS);
    },
    [data.background, data.lastObservedRevision, observeEnabled, onPenIdle, widgetId],
  );

  const toCanvasPoint = (event: React.PointerEvent<SVGSVGElement>): [number, number, number] => {
    const svg = svgRef.current;
    if (!svg) return [0, 0, 0.5];
    const rect = svg.getBoundingClientRect();
    const x = ((event.clientX - rect.left) / Math.max(rect.width, 1)) * VIEWBOX_W;
    const y = ((event.clientY - rect.top) / Math.max(rect.height, 1)) * VIEWBOX_H;
    const pressure =
      event.pointerType === "pen" && event.pressure > 0 ? event.pressure : 0.5;
    return [
      Math.round(x * 10) / 10,
      Math.round(y * 10) / 10,
      Math.round(pressure * 100) / 100,
    ];
  };

  const handlePointerDown = (event: React.PointerEvent<SVGSVGElement>) => {
    event.stopPropagation();
    if (penOnlyMode && event.pointerType !== "pen") {
      return;
    }
    if (event.button !== 0 && event.pointerType === "mouse") return;

    if (idleTimerRef.current !== null) {
      window.clearTimeout(idleTimerRef.current);
      idleTimerRef.current = null;
    }

    event.currentTarget.setPointerCapture(event.pointerId);
    activePointerIdRef.current = event.pointerId;

    const pt = toCanvasPoint(event);
    const size = tool === "highlighter" ? 18 : tool === "eraser" ? 24 : 5;
    const newStroke: SketchStroke = {
      id: `st-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      tool,
      color: colorToken,
      size,
      points: [pt],
    };
    setActiveStroke(newStroke);
  };

  const handlePointerMove = (event: React.PointerEvent<SVGSVGElement>) => {
    if (activePointerIdRef.current !== event.pointerId) return;
    event.stopPropagation();
    const pt = toCanvasPoint(event);
    setActiveStroke((prev) => {
      if (!prev) return prev;
      return { ...prev, points: [...prev.points, pt] };
    });
  };

  const finishStroke = (event: React.PointerEvent<SVGSVGElement>) => {
    if (activePointerIdRef.current !== event.pointerId) return;
    event.stopPropagation();
    activePointerIdRef.current = null;

    if (!activeStroke) return;
    const finished = activeStroke;
    setActiveStroke(null);
    setRedoStack([]);

    const nextStrokes = [...strokes, finished];
    const nextRevision = (data.revision ?? 0) + 1;
    onChange({
      ...data,
      strokes: nextStrokes,
      revision: nextRevision,
    });
    scheduleIdleObserve(nextStrokes, nextRevision);
  };

  const handleUndo = () => {
    if (strokes.length === 0) return;
    const popped = strokes[strokes.length - 1];
    const nextStrokes = strokes.slice(0, -1);
    const nextRevision = (data.revision ?? 0) + 1;
    setRedoStack((prev) => [...prev, popped]);
    onChange({
      ...data,
      strokes: nextStrokes,
      revision: nextRevision,
    });
  };

  const handleRedo = () => {
    if (redoStack.length === 0) return;
    const restored = redoStack[redoStack.length - 1];
    const nextStrokes = [...strokes, restored];
    const nextRevision = (data.revision ?? 0) + 1;
    setRedoStack((prev) => prev.slice(0, -1));
    onChange({
      ...data,
      strokes: nextStrokes,
      revision: nextRevision,
    });
  };

  const handleClear = () => {
    if (strokes.length === 0) return;
    setRedoStack([]);
    if (idleTimerRef.current !== null) {
      window.clearTimeout(idleTimerRef.current);
      idleTimerRef.current = null;
    }
    onChange({
      ...data,
      strokes: [],
      revision: (data.revision ?? 0) + 1,
    });
  };

  const handleExportPng = () => {
    const png = renderSketchToPngDataUrl(strokes, {
      width: VIEWBOX_W,
      height: VIEWBOX_H,
      background: data.background ?? "paper",
      theme: "light",
    });
    if (!png) return;
    const link = document.createElement("a");
    link.href = png;
    link.download = `sketch-${widgetId}.png`;
    link.click();
  };

  const renderedStrokes = useMemo(() => {
    const all = activeStroke ? [...strokes, activeStroke] : strokes;
    return all.map((st) => {
      const isEraser = st.tool === "eraser";
      const isHighlighter = st.tool === "highlighter";
      const outline = getStroke(st.points, {
        size: st.size,
        thinning: isHighlighter ? 0.1 : 0.55,
        smoothing: 0.5,
        streamline: 0.5,
        simulatePressure: st.points.every((p) => p[2] === 0.5 || p[2] === 0),
      });
      const d = getSvgPathFromStroke(outline);
      const fill = isEraser
        ? theme === "dark"
          ? "#1d1c1a"
          : "#fbf9f4"
        : resolveStrokeColor(st.color, theme);
      const opacity = isHighlighter ? 0.32 : 0.96;
      return { id: st.id, d, fill, opacity };
    });
  }, [activeStroke, strokes, theme]);

  return (
    <div className="flex flex-col h-full min-h-0">
      {/* Toolbar */}
      <div className="shrink-0 px-4 py-2 border-b border-[var(--separator)] bg-[var(--surface-secondary)] flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-0 rounded-lg border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
            <Button
              isIconOnly
              size="sm"
              variant={tool === "pen" ? "primary" : "ghost"}
              aria-label="钢笔"
              aria-pressed={tool === "pen"}
              onPress={() => setTool("pen")}
              className="h-8 w-8 min-w-8 rounded-none"
            >
              <Pen className="size-4" aria-hidden="true" />
            </Button>
            <Button
              isIconOnly
              size="sm"
              variant={tool === "highlighter" ? "primary" : "ghost"}
              aria-label="荧光笔"
              aria-pressed={tool === "highlighter"}
              onPress={() => setTool("highlighter")}
              className="h-8 w-8 min-w-8 rounded-none"
            >
              <Highlighter className="size-4" aria-hidden="true" />
            </Button>
            <Button
              isIconOnly
              size="sm"
              variant={tool === "eraser" ? "primary" : "ghost"}
              aria-label="橡皮"
              aria-pressed={tool === "eraser"}
              onPress={() => setTool("eraser")}
              className="h-8 w-8 min-w-8 rounded-none"
            >
              <Eraser className="size-4" aria-hidden="true" />
            </Button>
          </div>

          <div className="flex items-center gap-0" role="group" aria-label="笔迹颜色">
            {INK_PALETTE.map((ink) => {
              const selected = colorToken === ink.token && tool !== "eraser";
              return (
                <button
                  key={ink.token}
                  type="button"
                  aria-label={`颜色：${ink.label}`}
                  aria-pressed={selected}
                  onClick={() => {
                    setColorToken(ink.token);
                    if (tool === "eraser") setTool("pen");
                  }}
                  className="h-10 w-10 md:h-8 md:w-8 inline-flex items-center justify-center rounded-lg hover:bg-[var(--surface)] studio-motion"
                >
                  <span
                    className={`size-4 rounded-full border studio-motion ${
                      selected
                        ? "border-[var(--foreground)] scale-125 ring-2 ring-[var(--focus)] ring-offset-2 ring-offset-[var(--surface)]"
                        : "border-[var(--border)]"
                    }`}
                    style={{ backgroundColor: ink.cssVar }}
                  />
                </button>
              );
            })}
          </div>

          <Switch
            size="sm"
            isSelected={penOnlyMode}
            onChange={setPenOnlyMode}
          >
            <Switch.Content>
              <Switch.Control>
                <Switch.Thumb />
              </Switch.Control>
              <Label className="text-xs font-normal text-[var(--foreground)]">
                仅手写笔
              </Label>
            </Switch.Content>
          </Switch>
        </div>

        <div className="flex items-center gap-2">
          {extraAction}
          <Button
            isIconOnly
            size="sm"
            variant="ghost"
            aria-label="撤销"
            isDisabled={strokes.length === 0}
            onPress={handleUndo}
            className="h-8 w-8 min-w-8"
          >
            <Undo2 className="size-4" aria-hidden="true" />
          </Button>
          <Button
            isIconOnly
            size="sm"
            variant="ghost"
            aria-label="重做"
            isDisabled={redoStack.length === 0}
            onPress={handleRedo}
            className="h-8 w-8 min-w-8"
          >
            <Redo2 className="size-4" aria-hidden="true" />
          </Button>
          <Button
            isIconOnly
            size="sm"
            variant="ghost"
            aria-label="清空草稿纸"
            isDisabled={strokes.length === 0}
            onPress={handleClear}
            className="h-8 w-8 min-w-8"
          >
            <Trash2 className="size-4" aria-hidden="true" />
          </Button>
          <Button
            isIconOnly
            size="sm"
            variant="ghost"
            aria-label="导出草图 PNG"
            isDisabled={strokes.length === 0}
            onPress={handleExportPng}
            className="h-8 w-8 min-w-8"
          >
            <Download className="size-4" aria-hidden="true" />
          </Button>
        </div>
      </div>

      {/* Drawing canvas surface */}
      <div
        className="flex-1 min-h-0 relative overflow-hidden"
        style={{
          backgroundColor: theme === "dark" ? "#1d1c1a" : "#fbf9f4",
          backgroundImage:
            data.background === "grid" || data.background === "paper" || !data.background
              ? "radial-gradient(circle, var(--board-dot) 1px, transparent 1px)"
              : undefined,
          backgroundSize: "24px 24px",
        }}
      >
        <svg
          ref={svgRef}
          viewBox={`0 0 ${VIEWBOX_W} ${VIEWBOX_H}`}
          preserveAspectRatio="none"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={finishStroke}
          onPointerCancel={finishStroke}
          className="w-full h-full block touch-none cursor-crosshair select-none"
          aria-label="手绘草稿画布"
        >
          {renderedStrokes.map((st) => (
            <path key={st.id} d={st.d} fill={st.fill} fillOpacity={st.opacity} />
          ))}
        </svg>

        {strokes.length === 0 && !activeStroke ? (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-4">
            <span className="text-xs text-[var(--muted)]">
              {penOnlyMode ? "使用 Apple Pencil 书写或推导" : "在此画图、列公式或推演思路"}
            </span>
          </div>
        ) : null}
      </div>
    </div>
  );
}
