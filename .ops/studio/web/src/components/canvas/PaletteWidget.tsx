import { useRef, useState } from "react";
import { Button, Dropdown, Label, Surface, buttonVariants } from "@heroui/react";
import {
  Eraser,
  GripVertical,
  Highlighter,
  Lasso,
  MoreHorizontal,
  MousePointer2,
  Pen,
  Redo2,
  Undo2,
} from "lucide-react";

export type BoardTool = "select" | "pen" | "highlighter" | "eraser" | "lasso";
export type StrokeWidthTier = "thin" | "medium" | "thick";

export const INK_COLORS: { token: string; label: string; cssVar: string }[] = [
  { token: "ink", label: "墨黑", cssVar: "var(--ink-default)" },
  { token: "primary", label: "青绿", cssVar: "var(--ink-primary)" },
  { token: "danger", label: "朱红", cssVar: "var(--ink-danger)" },
  { token: "warning", label: "赭黄", cssVar: "var(--ink-warning)" },
];

export const STROKE_SIZE_BY_TIER: Record<StrokeWidthTier, number> = {
  thin: 3,
  medium: 5,
  thick: 9,
};

interface PaletteWidgetProps {
  tool: BoardTool;
  colorToken: string;
  sizeTier: StrokeWidthTier;
  canUndo: boolean;
  canRedo: boolean;
  hasAnyInk: boolean;
  onToolChange: (tool: BoardTool) => void;
  onColorChange: (token: string) => void;
  onCycleSize: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onClearAllInk: () => void;
}

export function PaletteWidget({
  tool,
  colorToken,
  sizeTier,
  canUndo,
  canRedo,
  hasAnyInk,
  onToolChange,
  onColorChange,
  onCycleSize,
  onUndo,
  onRedo,
  onClearAllInk,
}: PaletteWidgetProps) {
  const [collapsed, setCollapsed] = useState(false);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    ox: number;
    oy: number;
  } | null>(null);

  const handleDragStart = (event: React.PointerEvent<HTMLDivElement>) => {
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      ox: offset.x,
      oy: offset.y,
    };
  };

  const handleDragMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    event.stopPropagation();
    setOffset({
      x: Math.round(drag.ox + (event.clientX - drag.startX)),
      y: Math.round(drag.oy + (event.clientY - drag.startY)),
    });
  };

  const handleDragEnd = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current || dragRef.current.pointerId !== event.pointerId) return;
    event.stopPropagation();
    dragRef.current = null;
  };

  const sizeLabel = sizeTier === "thin" ? "细" : sizeTier === "thick" ? "粗" : "中";
  const dotRadius = sizeTier === "thin" ? 2.5 : sizeTier === "thick" ? 6 : 4;

  if (collapsed) {
    return (
      <div
        data-board-controls
        style={{ transform: `translate3d(${offset.x}px, ${offset.y}px, 0)` }}
        className="absolute bottom-4 left-4 z-20"
      >
        <Button
          isIconOnly
          variant="primary"
          size="md"
          aria-label="展开画板工具栏"
          onPress={() => setCollapsed(false)}
          className="h-12 w-12 min-w-12 rounded-xl"
        >
          <Pen className="size-4" aria-hidden="true" />
        </Button>
      </div>
    );
  }

  return (
    <div
      data-board-controls
      data-palette-widget="true"
      style={{ transform: `translate3d(${offset.x}px, ${offset.y}px, 0)` }}
      className="absolute bottom-4 left-4 z-20 max-w-[calc(100%-32px)]"
    >
      <Surface
        variant="default"
        className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2 py-2 flex flex-wrap items-center gap-2"
      >
        {/* Drag grip */}
        <div
          role="presentation"
          onPointerDown={handleDragStart}
          onPointerMove={handleDragMove}
          onPointerUp={handleDragEnd}
          onPointerCancel={handleDragEnd}
          className="h-8 w-6 flex items-center justify-center text-[var(--muted)] cursor-grab active:cursor-grabbing touch-none"
          title="拖动画板工具栏"
        >
          <GripVertical className="size-4" aria-hidden="true" />
        </div>

        {/* Tools */}
        <div
          role="group"
          aria-label="绘图工具"
          className="flex items-center gap-0 rounded-lg border border-[var(--border)] bg-[var(--surface-secondary)] overflow-hidden"
        >
          <Button
            isIconOnly
            size="sm"
            variant={tool === "select" ? "primary" : "ghost"}
            aria-label="选择与平移"
            aria-pressed={tool === "select"}
            onPress={() => onToolChange("select")}
            className="h-8 w-8 min-w-8 rounded-none"
          >
            <MousePointer2 className="size-4" aria-hidden="true" />
          </Button>
          <Button
            isIconOnly
            size="sm"
            variant={tool === "pen" ? "primary" : "ghost"}
            aria-label="画笔"
            aria-pressed={tool === "pen"}
            onPress={() => onToolChange("pen")}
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
            onPress={() => onToolChange("highlighter")}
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
            onPress={() => onToolChange("eraser")}
            className="h-8 w-8 min-w-8 rounded-none"
          >
            <Eraser className="size-4" aria-hidden="true" />
          </Button>
          <Button
            isIconOnly
            size="sm"
            variant={tool === "lasso" ? "primary" : "ghost"}
            aria-label="套索选择"
            aria-pressed={tool === "lasso"}
            onPress={() => onToolChange("lasso")}
            className="h-8 w-8 min-w-8 rounded-none"
          >
            <Lasso className="size-4" aria-hidden="true" />
          </Button>
        </div>

        {/* 4 restrained semantic ink colors */}
        <div role="group" aria-label="墨迹颜色" className="flex items-center gap-0">
          {INK_COLORS.map((ink) => {
            const selected =
              colorToken === ink.token && (tool === "pen" || tool === "highlighter");
            return (
              <button
                key={ink.token}
                type="button"
                aria-label={`颜色：${ink.label}`}
                aria-pressed={selected}
                onClick={() => {
                  onColorChange(ink.token);
                  if (tool === "select" || tool === "eraser" || tool === "lasso") {
                    onToolChange("pen");
                  }
                }}
                className="h-8 w-8 inline-flex items-center justify-center rounded-lg hover:bg-[var(--surface-secondary)] studio-motion"
              >
                <span
                  className={`size-4 rounded-full border studio-motion ${
                    selected
                      ? "border-[var(--foreground)] scale-110 ring-2 ring-[var(--focus)] ring-offset-2 ring-offset-[var(--surface)]"
                      : "border-[var(--border)]"
                  }`}
                  style={{ backgroundColor: ink.cssVar }}
                />
              </button>
            );
          })}
        </div>

        {/* Stroke thickness cycle button */}
        <Button
          isIconOnly
          size="sm"
          variant="ghost"
          aria-label={`笔迹粗细：${sizeLabel}`}
          onPress={onCycleSize}
          className="h-8 w-8 min-w-8"
        >
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <circle cx="8" cy="8" r={dotRadius} fill="currentColor" />
          </svg>
        </Button>

        {/* Undo / Redo */}
        <div className="flex items-center gap-0">
          <Button
            isIconOnly
            size="sm"
            variant="ghost"
            aria-label="撤销手绘"
            isDisabled={!canUndo}
            onPress={onUndo}
            className="h-8 w-8 min-w-8"
          >
            <Undo2 className="size-4" aria-hidden="true" />
          </Button>
          <Button
            isIconOnly
            size="sm"
            variant="ghost"
            aria-label="重做手绘"
            isDisabled={!canRedo}
            onPress={onRedo}
            className="h-8 w-8 min-w-8"
          >
            <Redo2 className="size-4" aria-hidden="true" />
          </Button>
        </div>

        {/* Overflow menu for secondary palette actions */}
        <Dropdown>
          <Dropdown.Trigger
            aria-label="画板更多工具"
            className={`${buttonVariants({
              variant: "ghost",
              size: "sm",
              isIconOnly: true,
            })} h-8 w-8 min-w-8`}
          >
            <MoreHorizontal className="size-4" aria-hidden="true" />
          </Dropdown.Trigger>
          <Dropdown.Popover placement="top end">
            <Dropdown.Menu
              onAction={(key) => {
                const id = String(key);
                if (id === "collapse") setCollapsed(true);
                else if (id === "clear-all") onClearAllInk();
              }}
            >
              <Dropdown.Item id="collapse" textValue="收起工具栏">
                <Label className="text-sm font-normal">收起工具栏</Label>
              </Dropdown.Item>
              {hasAnyInk ? (
                <Dropdown.Item
                  id="clear-all"
                  textValue="清空全部手绘"
                  variant="danger"
                >
                  <Label className="text-sm font-normal">清空全部手绘</Label>
                </Dropdown.Item>
              ) : null}
            </Dropdown.Menu>
          </Dropdown.Popover>
        </Dropdown>
      </Surface>
    </div>
  );
}
