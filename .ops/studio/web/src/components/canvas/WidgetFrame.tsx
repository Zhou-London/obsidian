import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Button, Chip, Dropdown, Label, Surface, buttonVariants } from "@heroui/react";
import { GripHorizontal, Minimize2, MoreHorizontal } from "lucide-react";
import type { Widget, WidgetLayout } from "@shared/types";
import { getWidgetTypeLabel } from "@/lib/labels";

export interface OverflowMenuItem {
  id: string;
  label: string;
  variant?: "default" | "danger";
  onAction: () => void;
}

interface WidgetFrameProps {
  widget: Widget;
  mode: "board" | "mobile";
  zoom: number;
  isHighlighted: boolean;
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
  onBringToFront: () => void;
  onLayoutChange: (nextLayout: WidgetLayout) => void;
  onInteractChange: (interacting: boolean) => void;
  onRemove?: () => void;
  overflowItems?: OverflowMenuItem[];
  headerExtra?: ReactNode;
  children: ReactNode;
}

const MIN_WIDTH = 320;
const MIN_HEIGHT = 240;

export function WidgetFrame({
  widget,
  mode,
  zoom,
  isHighlighted,
  isFullscreen,
  onToggleFullscreen,
  onBringToFront,
  onLayoutChange,
  onInteractChange,
  onRemove,
  overflowItems,
  headerExtra,
  children,
}: WidgetFrameProps) {
  const [draftLayout, setDraftLayout] = useState<WidgetLayout | null>(null);
  const dragStateRef = useRef<{
    kind: "drag" | "resize";
    startX: number;
    startY: number;
    origin: WidgetLayout;
  } | null>(null);

  const activeLayout = draftLayout ?? widget.layout;

  useEffect(() => {
    if (!isFullscreen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onToggleFullscreen();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isFullscreen, onToggleFullscreen]);

  const handleDragPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (mode !== "board" || isFullscreen) return;
    if (
      (event.target as HTMLElement).closest(
        "button, input, textarea, a, [role='switch'], [data-slot='dropdown-trigger']",
      )
    ) {
      return;
    }
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    onBringToFront();
    onInteractChange(true);
    dragStateRef.current = {
      kind: "drag",
      startX: event.clientX,
      startY: event.clientY,
      origin: widget.layout,
    };
    setDraftLayout(widget.layout);
  };

  const handleResizePointerDown = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (mode !== "board" || isFullscreen) return;
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    onBringToFront();
    onInteractChange(true);
    dragStateRef.current = {
      kind: "resize",
      startX: event.clientX,
      startY: event.clientY,
      origin: widget.layout,
    };
    setDraftLayout(widget.layout);
  };

  const handlePointerMove = (event: React.PointerEvent) => {
    const drag = dragStateRef.current;
    if (!drag) return;
    event.stopPropagation();
    const dx = (event.clientX - drag.startX) / Math.max(zoom, 0.25);
    const dy = (event.clientY - drag.startY) / Math.max(zoom, 0.25);

    if (drag.kind === "drag") {
      setDraftLayout({
        ...drag.origin,
        x: Math.round(drag.origin.x + dx),
        y: Math.round(drag.origin.y + dy),
      });
    } else {
      setDraftLayout({
        ...drag.origin,
        w: Math.max(MIN_WIDTH, Math.round(drag.origin.w + dx)),
        h: Math.max(MIN_HEIGHT, Math.round(drag.origin.h + dy)),
      });
    }
  };

  const handlePointerUp = (event: React.PointerEvent) => {
    if (!dragStateRef.current) return;
    event.stopPropagation();
    const finalLayout = draftLayout;
    dragStateRef.current = null;
    setDraftLayout(null);
    onInteractChange(false);
    if (finalLayout) {
      onLayoutChange(finalLayout);
    }
  };

  const isAnnotation =
    widget.type === "knowledge-card" && widget.data.variant === "annotation";
  const isUnderstood =
    (widget.type === "knowledge-card" &&
      widget.data.variant !== "annotation" &&
      widget.data.masteryStatus === "understood") ||
    (widget.type === "interactive-web" &&
      widget.data.masteryStatus === "understood");

  const frameSurfaceClass = isAnnotation
    ? "bg-[var(--danger-soft)] border border-[var(--danger)]/35"
    : isUnderstood
      ? "bg-[var(--surface)] border border-[var(--success)]/50"
      : "bg-[var(--surface)] border border-[var(--border)]";

  const combinedMenuItems: OverflowMenuItem[] = [
    ...(!isFullscreen
      ? [
          {
            id: "__fullscreen__",
            label: "全屏显示",
            variant: "default" as const,
            onAction: onToggleFullscreen,
          },
        ]
      : []),
    ...(overflowItems ?? []),
    ...(onRemove && !widget.locked
      ? [
          {
            id: "__remove__",
            label: "移除组件",
            variant: "danger" as const,
            onAction: onRemove,
          },
        ]
      : []),
  ];

  const wrapperStyle: React.CSSProperties | undefined = isFullscreen
    ? undefined
    : mode === "board"
      ? {
          position: "absolute",
          left: 0,
          top: 0,
          width: activeLayout.w,
          height: activeLayout.h,
          zIndex: activeLayout.z,
          transform: `translate3d(${activeLayout.x}px, ${activeLayout.y}px, 0)`,
        }
      : undefined;

  const wrapperClass = isFullscreen
    ? "fixed inset-0 z-50 flex flex-col bg-[var(--background)] p-0 md:p-4"
    : mode === "board"
      ? "will-change-transform"
      : "w-full h-full flex flex-col min-h-0";

  const frameContent = (
    <div
      style={wrapperStyle}
      className={wrapperClass}
      data-widget-id={widget.id}
      data-widget-type={widget.type}
      onPointerDown={mode === "board" && !isFullscreen ? onBringToFront : undefined}
    >
      <Surface
        variant="default"
        className={`flex flex-col w-full h-full min-h-0 overflow-hidden ${
          isFullscreen
            ? "rounded-none md:rounded-xl"
            : mode === "board"
              ? "rounded-xl"
              : "rounded-none"
        } ${frameSurfaceClass} ${isHighlighted ? "studio-widget-highlight" : ""}`}
      >
        <div
          onPointerDown={handleDragPointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          className={`h-12 shrink-0 px-4 border-b border-[var(--separator)] flex items-center justify-between gap-2 select-none ${
            mode === "board" && !isFullscreen ? "cursor-grab active:cursor-grabbing" : ""
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            {mode === "board" && !isFullscreen ? (
              <GripHorizontal
                className="size-4 shrink-0 text-[var(--muted)]"
                aria-hidden="true"
              />
            ) : null}
            <span className="text-sm font-medium truncate text-[var(--foreground)]">
              {widget.title || getWidgetTypeLabel(widget.type)}
            </span>
            {isAnnotation ? (
              <Chip size="sm" color="danger" variant="soft">
                <Chip.Label className="text-xs font-normal">批注</Chip.Label>
              </Chip>
            ) : null}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {headerExtra}

            {combinedMenuItems.length > 0 ? (
              <Dropdown>
                <Dropdown.Trigger
                  aria-label={`${widget.title || getWidgetTypeLabel(widget.type)}更多操作`}
                  className={`${buttonVariants({
                    variant: "ghost",
                    size: "sm",
                    isIconOnly: true,
                  })} h-8 w-8 min-w-8`}
                >
                  <MoreHorizontal className="size-4" aria-hidden="true" />
                </Dropdown.Trigger>
                <Dropdown.Popover placement="bottom end">
                  <Dropdown.Menu
                    onAction={(key) => {
                      const found = combinedMenuItems.find((i) => i.id === String(key));
                      found?.onAction();
                    }}
                  >
                    {combinedMenuItems.map((item) => (
                      <Dropdown.Item
                        key={item.id}
                        id={item.id}
                        textValue={item.label}
                        variant={item.variant === "danger" ? "danger" : "default"}
                      >
                        <Label className="text-sm font-normal">{item.label}</Label>
                      </Dropdown.Item>
                    ))}
                  </Dropdown.Menu>
                </Dropdown.Popover>
              </Dropdown>
            ) : null}

            {isFullscreen ? (
              <Button
                variant="secondary"
                size="sm"
                aria-label="退出全屏"
                onPress={onToggleFullscreen}
                className="h-8 px-2 text-xs font-medium"
              >
                <Minimize2 className="size-4" aria-hidden="true" />
                <span>退出全屏</span>
              </Button>
            ) : null}
          </div>
        </div>

        <div className="flex-1 min-h-0 flex flex-col overflow-hidden relative">
          {children}
        </div>

        {mode === "board" && !isFullscreen ? (
          <button
            type="button"
            aria-label={`调整${widget.title}尺寸`}
            onPointerDown={handleResizePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            className="absolute bottom-0 right-0 h-8 w-8 cursor-nwse-resize flex items-end justify-end p-2 text-[var(--muted)] hover:text-[var(--foreground)] touch-none"
          >
            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
              <path
                d="M9 1L1 9M9 5L5 9"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
              />
            </svg>
          </button>
        ) : null}
      </Surface>
    </div>
  );

  if (isFullscreen && typeof document !== "undefined") {
    return createPortal(frameContent, document.body);
  }

  return frameContent;
}
