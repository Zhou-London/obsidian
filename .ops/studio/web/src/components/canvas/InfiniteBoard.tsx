import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Button, Dropdown, Label, Surface, buttonVariants } from "@heroui/react";
import { getStroke } from "perfect-freehand";
import { MessageSquare, Minus, MoreHorizontal, Plus } from "lucide-react";
import type { BoardViewport, InkGroupWidget, SketchStroke, Widget } from "@shared/types";
import {
  PaletteWidget,
  STROKE_SIZE_BY_TIER,
  type BoardTool,
  type StrokeWidthTier,
} from "@/components/canvas/PaletteWidget";
import {
  getSvgPathFromStroke,
  resolveStrokeColor,
  strokeIntersectsLasso,
} from "@/lib/media";
import { useTheme } from "@/lib/theme";

export interface FocusWidgetRequest {
  widgetId: string;
  seq: number;
  targetZoom?: number;
}

export interface LassoMatch {
  polygon: [number, number][];
  centroid: { x: number; y: number };
  matchedByGroup: Record<string, string[]>;
  groupIds: string[];
  totalStrokes: number;
  canMerge: boolean;
  canSplit: boolean;
}

interface InfiniteBoardProps {
  boardKey: string;
  viewport: BoardViewport;
  widgets: Widget[];
  focusRequest: FocusWidgetRequest | null;
  penOnly: boolean;
  activeTool: BoardTool;
  colorToken: string;
  sizeTier: StrokeWidthTier;
  canUndoInk: boolean;
  canRedoInk: boolean;
  collapsedCount: number;
  onToolChange: (tool: BoardTool) => void;
  onColorChange: (token: string) => void;
  onCycleSize: () => void;
  onUndoInk: () => void;
  onRedoInk: () => void;
  onClearAllInk: () => void;
  onFocusHandled: () => void;
  onViewportCommit: (viewport: BoardViewport) => void;
  onFocusChat?: () => void;
  onOpenCollapsed?: () => void;
  onClearSelection: () => void;
  onBackgroundStrokeComplete: (boardStroke: SketchStroke) => void;
  onBackgroundErasePath: (eraserPath: [number, number][]) => void;
  onLassoMerge: (groupIds: string[]) => void;
  onLassoSplit: (matchedByGroup: Record<string, string[]>) => void;
  children: (ctx: { zoom: number; isBoardPanning: boolean }) => ReactNode;
}

const MIN_ZOOM = 0.3;
const MAX_ZOOM = 1.8;

function clampZoom(value: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(value * 100) / 100));
}

export function InfiniteBoard({
  boardKey,
  viewport,
  widgets,
  focusRequest,
  penOnly,
  activeTool,
  colorToken,
  sizeTier,
  canUndoInk,
  canRedoInk,
  collapsedCount,
  onToolChange,
  onColorChange,
  onCycleSize,
  onUndoInk,
  onRedoInk,
  onClearAllInk,
  onFocusHandled,
  onViewportCommit,
  onFocusChat,
  onOpenCollapsed,
  onClearSelection,
  onBackgroundStrokeComplete,
  onBackgroundErasePath,
  onLassoMerge,
  onLassoSplit,
  children,
}: InfiniteBoardProps) {
  const { resolved: theme } = useTheme();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [localViewport, setLocalViewport] = useState<BoardViewport>(viewport);
  const [smoothPan, setSmoothPan] = useState(false);
  const [isPanning, setIsPanning] = useState(false);
  const [liveStroke, setLiveStroke] = useState<SketchStroke | null>(null);
  const [lassoPoints, setLassoPoints] = useState<[number, number][] | null>(null);
  const [lassoMatch, setLassoMatch] = useState<LassoMatch | null>(null);

  const localViewportRef = useRef<BoardViewport>(localViewport);
  localViewportRef.current = localViewport;
  const widgetsRef = useRef<Widget[]>(widgets);
  widgetsRef.current = widgets;
  const onViewportCommitRef = useRef(onViewportCommit);
  onViewportCommitRef.current = onViewportCommit;
  const onFocusHandledRef = useRef(onFocusHandled);
  onFocusHandledRef.current = onFocusHandled;

  const smoothTimerRef = useRef<number | null>(null);
  const lastHandledFocusSeqRef = useRef<number>(0);
  const lastSyncedBoardKeyRef = useRef<string>(boardKey);

  const activePointerRef = useRef<
    | {
        mode: "pan";
        pointerId: number;
        startX: number;
        startY: number;
        vx: number;
        vy: number;
      }
    | {
        mode: "draw";
        pointerId: number;
        stroke: SketchStroke;
      }
    | {
        mode: "erase";
        pointerId: number;
        points: [number, number][];
      }
    | {
        mode: "lasso";
        pointerId: number;
        points: [number, number][];
      }
    | null
  >(null);

  const clearSmoothTimer = useCallback(() => {
    if (smoothTimerRef.current !== null) {
      window.clearTimeout(smoothTimerRef.current);
      smoothTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => clearSmoothTimer();
  }, [clearSmoothTimer]);

  // Only sync viewport from server prop when switching to a different node/board
  useEffect(() => {
    if (lastSyncedBoardKeyRef.current !== boardKey) {
      lastSyncedBoardKeyRef.current = boardKey;
      clearSmoothTimer();
      setSmoothPan(false);
      setLocalViewport(viewport);
      setLassoMatch(null);
    }
  }, [boardKey, viewport, clearSmoothTimer]);

  // Smooth <300ms pan-to-focus triggered strictly once per unique focusRequest.seq
  useEffect(() => {
    if (!focusRequest) return;
    if (focusRequest.seq === lastHandledFocusSeqRef.current) return;
    lastHandledFocusSeqRef.current = focusRequest.seq;

    const target = widgetsRef.current.find((w) => w.id === focusRequest.widgetId);
    const el = containerRef.current;
    if (!target || !el) {
      onFocusHandledRef.current();
      return;
    }
    const rect = el.getBoundingClientRect();
    const zoom =
      typeof focusRequest.targetZoom === "number"
        ? clampZoom(focusRequest.targetZoom)
        : clampZoom(Math.max(0.85, Math.min(1.05, localViewportRef.current.zoom)));
    const centerX = target.layout.x + target.layout.w / 2;
    const centerY = target.layout.y + target.layout.h / 2;
    const next: BoardViewport = {
      x: Math.round(rect.width / 2 - centerX * zoom),
      y: Math.round(rect.height / 2 - centerY * zoom),
      zoom,
    };

    clearSmoothTimer();
    setSmoothPan(true);
    setLocalViewport(next);
    onViewportCommitRef.current(next);
    smoothTimerRef.current = window.setTimeout(() => {
      smoothTimerRef.current = null;
      setSmoothPan(false);
      onFocusHandledRef.current();
    }, 260);
  }, [focusRequest, clearSmoothTimer]);

  const toBoardPoint = useCallback(
    (clientX: number, clientY: number): [number, number] => {
      const el = containerRef.current;
      if (!el) return [0, 0];
      const rect = el.getBoundingClientRect();
      const vp = localViewportRef.current;
      const x = (clientX - rect.left - vp.x) / Math.max(vp.zoom, 0.25);
      const y = (clientY - rect.top - vp.y) / Math.max(vp.zoom, 0.25);
      return [Math.round(x * 10) / 10, Math.round(y * 10) / 10];
    },
    [],
  );

  const handleFitAll = useCallback(() => {
    const el = containerRef.current;
    const list = widgetsRef.current;
    if (!el || list.length === 0) return;
    const rect = el.getBoundingClientRect();
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const w of list) {
      minX = Math.min(minX, w.layout.x);
      minY = Math.min(minY, w.layout.y);
      maxX = Math.max(maxX, w.layout.x + w.layout.w);
      maxY = Math.max(maxY, w.layout.y + w.layout.h);
    }
    const padding = 48;
    const contentW = Math.max(1, maxX - minX + padding * 2);
    const contentH = Math.max(1, maxY - minY + padding * 2);
    const zoom = clampZoom(Math.min(1, rect.width / contentW, rect.height / contentH));
    const next: BoardViewport = {
      x: Math.round((rect.width - (maxX - minX) * zoom) / 2 - minX * zoom),
      y: Math.round((rect.height - (maxY - minY) * zoom) / 2 - minY * zoom),
      zoom,
    };
    clearSmoothTimer();
    setSmoothPan(true);
    setLocalViewport(next);
    onViewportCommitRef.current(next);
    smoothTimerRef.current = window.setTimeout(() => {
      smoothTimerRef.current = null;
      setSmoothPan(false);
    }, 260);
  }, [clearSmoothTimer]);

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.button !== 1 && event.pointerType === "mouse") return;
    const target = event.target as HTMLElement;
    if (target.closest("[data-board-controls], [data-lasso-bar], [data-ink-controls]")) {
      return;
    }

    // Non-ink widgets always own their own events
    const widgetHost = target.closest("[data-widget-id]") as HTMLElement | null;
    if (widgetHost && widgetHost.dataset.widgetType !== "ink-group") {
      return;
    }

    setLassoMatch(null);

    const isPen = event.pointerType === "pen";
    const isTouch = event.pointerType === "touch";
    const wantsMiddlePan = event.button === 1;

    // Apple Pencil draws directly on background canvas anytime (unless eraser/lasso is selected)
    const effectiveTool: BoardTool = wantsMiddlePan
      ? "select"
      : isPen
        ? activeTool === "eraser" || activeTool === "highlighter" || activeTool === "lasso"
          ? activeTool
          : "pen"
        : isTouch && penOnly
          ? "select"
          : activeTool;

    if (effectiveTool === "select") {
      onClearSelection();
      event.currentTarget.setPointerCapture(event.pointerId);
      clearSmoothTimer();
      setSmoothPan(false);
      setIsPanning(true);
      activePointerRef.current = {
        mode: "pan",
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        vx: localViewportRef.current.x,
        vy: localViewportRef.current.y,
      };
      return;
    }

    onClearSelection();
    event.currentTarget.setPointerCapture(event.pointerId);
    const [bx, by] = toBoardPoint(event.clientX, event.clientY);

    if (effectiveTool === "eraser") {
      activePointerRef.current = {
        mode: "erase",
        pointerId: event.pointerId,
        points: [[bx, by]],
      };
      return;
    }

    if (effectiveTool === "lasso") {
      activePointerRef.current = {
        mode: "lasso",
        pointerId: event.pointerId,
        points: [[bx, by]],
      };
      setLassoPoints([[bx, by]]);
      return;
    }

    const pressure = isPen && event.pressure > 0 ? event.pressure : 0.5;
    const baseSize = STROKE_SIZE_BY_TIER[sizeTier];
    const stroke: SketchStroke = {
      id: `st-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      tool: effectiveTool === "highlighter" ? "highlighter" : "pen",
      color: colorToken,
      size: effectiveTool === "highlighter" ? baseSize * 3.5 : baseSize,
      points: [[bx, by, Math.round(pressure * 100) / 100]],
    };
    activePointerRef.current = {
      mode: "draw",
      pointerId: event.pointerId,
      stroke,
    };
    setLiveStroke(stroke);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const active = activePointerRef.current;
    if (!active || active.pointerId !== event.pointerId) return;

    if (active.mode === "pan") {
      setLocalViewport((prev) => ({
        ...prev,
        x: Math.round(active.vx + (event.clientX - active.startX)),
        y: Math.round(active.vy + (event.clientY - active.startY)),
      }));
      return;
    }

    const [bx, by] = toBoardPoint(event.clientX, event.clientY);

    if (active.mode === "draw") {
      const pressure =
        event.pointerType === "pen" && event.pressure > 0 ? event.pressure : 0.5;
      active.stroke = {
        ...active.stroke,
        points: [...active.stroke.points, [bx, by, Math.round(pressure * 100) / 100]],
      };
      setLiveStroke(active.stroke);
      return;
    }

    if (active.mode === "erase") {
      active.points.push([bx, by]);
      return;
    }

    if (active.mode === "lasso") {
      active.points.push([bx, by]);
      setLassoPoints([...active.points]);
    }
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    const active = activePointerRef.current;
    if (!active || active.pointerId !== event.pointerId) return;
    activePointerRef.current = null;

    if (active.mode === "pan") {
      setIsPanning(false);
      onViewportCommitRef.current(localViewportRef.current);
      return;
    }

    if (active.mode === "draw") {
      const finished = active.stroke;
      setLiveStroke(null);
      if (finished.points.length >= 1) {
        onBackgroundStrokeComplete(finished);
      }
      return;
    }

    if (active.mode === "erase") {
      if (active.points.length > 0) {
        onBackgroundErasePath(active.points);
      }
      return;
    }

    if (active.mode === "lasso") {
      const poly = active.points;
      setLassoPoints(null);
      if (poly.length < 4) return;

      const inkGroups = widgetsRef.current.filter(
        (w): w is InkGroupWidget => w.type === "ink-group",
      );
      const matchedByGroup: Record<string, string[]> = {};
      const groupIds: string[] = [];
      let totalStrokes = 0;
      let hasPartialGroup = false;

      for (const grp of inkGroups) {
        const hitIds = grp.data.strokes
          .filter((st) =>
            strokeIntersectsLasso(st, poly, grp.layout.x, grp.layout.y),
          )
          .map((st) => st.id);
        if (hitIds.length > 0) {
          matchedByGroup[grp.id] = hitIds;
          groupIds.push(grp.id);
          totalStrokes += hitIds.length;
          if (hitIds.length < grp.data.strokes.length) {
            hasPartialGroup = true;
          }
        }
      }

      if (totalStrokes === 0) return;

      const sumX = poly.reduce((acc, p) => acc + p[0], 0);
      const sumY = poly.reduce((acc, p) => acc + p[1], 0);
      setLassoMatch({
        polygon: poly,
        centroid: { x: sumX / poly.length, y: sumY / poly.length },
        matchedByGroup,
        groupIds,
        totalStrokes,
        canMerge: groupIds.length >= 2,
        canSplit: hasPartialGroup,
      });
    }
  };

  const handleWheel = (event: React.WheelEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    const widgetHost = target.closest("[data-widget-id]") as HTMLElement | null;
    if (
      widgetHost &&
      widgetHost.dataset.widgetType !== "ink-group" &&
      !event.ctrlKey &&
      !event.metaKey
    ) {
      return;
    }
    event.preventDefault();
    const el = containerRef.current;
    if (!el) return;
    clearSmoothTimer();
    setSmoothPan(false);

    const curr = localViewportRef.current;
    if (event.ctrlKey || event.metaKey) {
      const rect = el.getBoundingClientRect();
      const pointerX = event.clientX - rect.left;
      const pointerY = event.clientY - rect.top;
      const factor = event.deltaY < 0 ? 1.08 : 0.92;
      const nextZoom = clampZoom(curr.zoom * factor);
      const scaleChange = nextZoom / curr.zoom;
      const next: BoardViewport = {
        x: Math.round(pointerX - (pointerX - curr.x) * scaleChange),
        y: Math.round(pointerY - (pointerY - curr.y) * scaleChange),
        zoom: nextZoom,
      };
      setLocalViewport(next);
      onViewportCommitRef.current(next);
    } else {
      const next: BoardViewport = {
        ...curr,
        x: Math.round(curr.x - event.deltaX),
        y: Math.round(curr.y - event.deltaY),
      };
      setLocalViewport(next);
      onViewportCommitRef.current(next);
    }
  };

  const stepZoom = (delta: number) => {
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const cx = rect.width / 2;
    const cy = rect.height / 2;
    const curr = localViewportRef.current;
    const nextZoom = clampZoom(curr.zoom + delta);
    const scaleChange = nextZoom / curr.zoom;
    const next: BoardViewport = {
      x: Math.round(cx - (cx - curr.x) * scaleChange),
      y: Math.round(cy - (cy - curr.y) * scaleChange),
      zoom: nextZoom,
    };
    clearSmoothTimer();
    setSmoothPan(true);
    setLocalViewport(next);
    onViewportCommitRef.current(next);
    smoothTimerRef.current = window.setTimeout(() => {
      smoothTimerRef.current = null;
      setSmoothPan(false);
    }, 240);
  };

  const resetZoom = () => {
    const next: BoardViewport = { ...localViewportRef.current, zoom: 1 };
    clearSmoothTimer();
    setSmoothPan(true);
    setLocalViewport(next);
    onViewportCommitRef.current(next);
    smoothTimerRef.current = window.setTimeout(() => {
      smoothTimerRef.current = null;
      setSmoothPan(false);
    }, 240);
  };

  const liveStrokePath = useMemo(() => {
    if (!liveStroke) return null;
    const isHighlighter = liveStroke.tool === "highlighter";
    const outline = getStroke(liveStroke.points, {
      size: liveStroke.size,
      thinning: isHighlighter ? 0.1 : 0.55,
      smoothing: 0.5,
      streamline: 0.5,
      simulatePressure: liveStroke.points.every((p) => p[2] === 0.5 || p[2] === 0),
    });
    return {
      d: getSvgPathFromStroke(outline),
      fill: resolveStrokeColor(liveStroke.color, theme),
      opacity: isHighlighter ? 0.32 : 0.96,
    };
  }, [liveStroke, theme]);

  const activeLassoPoly = lassoPoints ?? lassoMatch?.polygon ?? null;
  const lassoPathD = useMemo(() => {
    if (!activeLassoPoly || activeLassoPoly.length < 2) return "";
    return (
      activeLassoPoly
        .map(([x, y], i) => `${i === 0 ? "M" : "L"}${x} ${y}`)
        .join(" ") + (lassoMatch ? " Z" : "")
    );
  }, [activeLassoPoly, lassoMatch]);

  const hasAnyInk = widgets.some((w) => w.type === "ink-group");
  const cursorClass =
    activeTool === "select"
      ? isPanning
        ? "cursor-grabbing"
        : "cursor-grab"
      : "cursor-crosshair";

  return (
    <div
      ref={containerRef}
      data-infinite-board="true"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onWheel={handleWheel}
      className={`relative flex-1 min-h-0 overflow-hidden studio-board-surface select-none touch-none ${cursorClass}`}
    >
      <div
        className={`absolute left-0 top-0 origin-top-left ${
          smoothPan ? "studio-board-pan-smooth" : ""
        }`}
        style={{
          transform: `translate3d(${localViewport.x}px, ${localViewport.y}px, 0) scale(${localViewport.zoom})`,
        }}
      >
        {children({ zoom: localViewport.zoom, isBoardPanning: isPanning })}

        {/* Live freehand ink & lasso SVG overlay in board coordinates */}
        {liveStrokePath || lassoPathD ? (
          <svg
            width="1"
            height="1"
            className="absolute left-0 top-0 overflow-visible pointer-events-none"
            style={{ zIndex: 9990 }}
          >
            {liveStrokePath ? (
              <path
                d={liveStrokePath.d}
                fill={liveStrokePath.fill}
                fillOpacity={liveStrokePath.opacity}
              />
            ) : null}
            {lassoPathD ? (
              <path
                d={lassoPathD}
                fill="var(--accent-soft)"
                fillOpacity={0.3}
                stroke="var(--accent)"
                strokeWidth={2}
                strokeDasharray="6 4"
              />
            ) : null}
          </svg>
        ) : null}

        {/* Lasso action bar anchored near selection centroid */}
        {lassoMatch ? (
          <div
            data-lasso-bar
            style={{
              position: "absolute",
              left: 0,
              top: 0,
              zIndex: 9995,
              transform: `translate3d(${Math.round(lassoMatch.centroid.x)}px, ${Math.round(
                lassoMatch.centroid.y - 48,
              )}px, 0)`,
            }}
          >
            <Surface
              variant="default"
              className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2 py-2 flex items-center gap-2"
            >
              <span className="text-xs text-[var(--muted)] px-2">
                已选 {lassoMatch.totalStrokes} 笔
              </span>
              {lassoMatch.canMerge ? (
                <Button
                  size="sm"
                  variant="primary"
                  onPress={() => {
                    onLassoMerge(lassoMatch.groupIds);
                    setLassoMatch(null);
                  }}
                  className="h-8 px-2 text-xs font-medium"
                >
                  合并为一组
                </Button>
              ) : null}
              {lassoMatch.canSplit ? (
                <Button
                  size="sm"
                  variant="secondary"
                  onPress={() => {
                    onLassoSplit(lassoMatch.matchedByGroup);
                    setLassoMatch(null);
                  }}
                  className="h-8 px-2 text-xs font-medium"
                >
                  拆分为新组件
                </Button>
              ) : null}
              <Button
                size="sm"
                variant="ghost"
                onPress={() => setLassoMatch(null)}
                className="h-8 px-2 text-xs font-normal"
              >
                取消
              </Button>
            </Surface>
          </div>
        ) : null}
      </div>

      {/* Draggable Floating Palette Component */}
      <PaletteWidget
        tool={activeTool}
        colorToken={colorToken}
        sizeTier={sizeTier}
        canUndo={canUndoInk}
        canRedo={canRedoInk}
        hasAnyInk={hasAnyInk}
        onToolChange={onToolChange}
        onColorChange={onColorChange}
        onCycleSize={onCycleSize}
        onUndo={onUndoInk}
        onRedo={onRedoInk}
        onClearAllInk={onClearAllInk}
      />

      {/* Compact Bottom-Right Viewport Dock (icon controls + overflow Dropdown, zero text pill sprawl) */}
      <div
        data-board-controls
        className="absolute bottom-4 right-4 z-20 flex items-center gap-2"
      >
        {onFocusChat ? (
          <Button
            isIconOnly
            variant="secondary"
            size="sm"
            aria-label="回到对话"
            onPress={onFocusChat}
            className="h-10 w-10 min-w-10 border border-[var(--border)] bg-[var(--surface)]"
          >
            <MessageSquare className="size-4" aria-hidden="true" />
          </Button>
        ) : null}

        <Surface
          variant="default"
          className="flex items-center gap-0 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-0 overflow-hidden"
        >
          <Button
            isIconOnly
            variant="ghost"
            size="sm"
            aria-label="缩小画布"
            onPress={() => stepZoom(-0.15)}
            className="h-10 w-10 min-w-10 rounded-none"
          >
            <Minus className="size-4" aria-hidden="true" />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            aria-label="重置缩放为100%"
            onPress={resetZoom}
            className="h-10 px-2 rounded-none font-mono text-xs tabular-nums"
          >
            {Math.round(localViewport.zoom * 100)}%
          </Button>
          <Button
            isIconOnly
            variant="ghost"
            size="sm"
            aria-label="放大画布"
            onPress={() => stepZoom(0.15)}
            className="h-10 w-10 min-w-10 rounded-none"
          >
            <Plus className="size-4" aria-hidden="true" />
          </Button>
          <Dropdown>
            <Dropdown.Trigger
              aria-label="画布视图操作"
              className={`${buttonVariants({
                variant: "ghost",
                size: "sm",
                isIconOnly: true,
              })} h-10 w-10 min-w-10 rounded-none border-l border-[var(--separator)]`}
            >
              <MoreHorizontal className="size-4" aria-hidden="true" />
            </Dropdown.Trigger>
            <Dropdown.Popover placement="top end">
              <Dropdown.Menu
                onAction={(key) => {
                  const id = String(key);
                  if (id === "fit") handleFitAll();
                  else if (id === "reset") resetZoom();
                  else if (id === "chat") onFocusChat?.();
                  else if (id === "collapsed") onOpenCollapsed?.();
                }}
              >
                <Dropdown.Item id="fit" textValue="适应全部组件">
                  <Label className="text-sm font-normal">适应全部组件</Label>
                </Dropdown.Item>
                <Dropdown.Item id="reset" textValue="重置缩放到 100%">
                  <Label className="text-sm font-normal">重置缩放到 100%</Label>
                </Dropdown.Item>
                {onFocusChat ? (
                  <Dropdown.Item id="chat" textValue="回到对话">
                    <Label className="text-sm font-normal">回到对话</Label>
                  </Dropdown.Item>
                ) : null}
                {collapsedCount > 0 && onOpenCollapsed ? (
                  <Dropdown.Item
                    id="collapsed"
                    textValue={`查看已替换旧卡（${collapsedCount}）`}
                  >
                    <Label className="text-sm font-normal">
                      查看已替换旧卡（{collapsedCount}）
                    </Label>
                  </Dropdown.Item>
                ) : null}
              </Dropdown.Menu>
            </Dropdown.Popover>
          </Dropdown>
        </Surface>
      </div>
    </div>
  );
}
