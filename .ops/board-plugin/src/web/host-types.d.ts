declare module "@/components/AppShell" {
  import type { ReactNode } from "react";

  export interface AppShellOverflowItem {
    id: string;
    label: string;
    onAction: () => void;
  }

  export interface AppShellProps {
    title: string;
    backTo?: string;
    backLabel?: string;
    headerMeta?: ReactNode;
    headerActions?: ReactNode;
    mobileOverflowItems?: AppShellOverflowItem[];
    fullBleed?: boolean;
    showNavSwitcher?: boolean;
    children: ReactNode;
  }

  export function AppShell(props: AppShellProps): ReactNode;
}

declare module "@/components/canvas/WidgetFrame" {
  export interface OverflowMenuItem {
    id: string;
    label: string;
    onAction: () => void;
  }
}

declare module "@/components/RichMarkdown" {
  import type { ReactNode } from "react";

  export interface RichMarkdownProps {
    markdown: string;
    slug?: string;
    assetBaseUrl?: string;
    className?: string;
    inline?: boolean;
  }

  export function RichMarkdown(props: RichMarkdownProps): ReactNode;
}

declare module "@/components/widgets/SketchWidget" {
  import type { ReactNode } from "react";
  import type { SketchWidgetData } from "@open-board/core";

  export interface SketchWidgetProps {
    widgetId: string;
    data: SketchWidgetData;
    observeEnabled?: boolean;
    onChange: (next: SketchWidgetData) => void;
    onPenIdle?: (widgetId: string, revision: number, pngBase64: string) => void;
    extraAction?: ReactNode;
    className?: string;
  }

  export function SketchWidget(props: SketchWidgetProps): ReactNode;
}

declare module "@/lib/api" {
  export class ApiError extends Error {
    readonly status: number;
    readonly body: unknown;
  }
  export function requestJson<T>(url: string, init?: RequestInit): Promise<T>;
}

declare module "@/lib/media" {
  import type { SketchStroke } from "@open-board/core";

  export function useIsDesktopBoard(): boolean;
  export function renderInkGroupToPngDataUrl(
    strokes: SketchStroke[],
    width: number,
    height: number,
    theme?: "light" | "dark",
  ): string;
  export function renderSketchToPngDataUrl(
    strokes: SketchStroke[],
    options?: {
      width?: number;
      height?: number;
      background?: "plain" | "paper" | "grid" | "blank";
      theme?: "light" | "dark";
    },
  ): string;
}

declare module "@/lib/ws" {
  import type { WsEvent } from "@open-board/core";

  export function useStudioSocket(
    roomKey: string | null,
    onEvent: (event: WsEvent) => void,
  ): void;
}

declare module "@/pages/BoardPage" {
  import type { Dispatch, ReactNode, SetStateAction } from "react";
  import type { BoardState, Widget, WsEvent } from "@open-board/core";
  import type { AppShellOverflowItem } from "@/components/AppShell";
  import type { OverflowMenuItem } from "@/components/canvas/WidgetFrame";

  export interface BoardPagePluginContext {
    board: BoardState;
    isStreaming: boolean;
    setBoard: Dispatch<SetStateAction<BoardState | null>>;
    refreshBoard: () => Promise<void>;
    mutateBoard: (updater: (prev: BoardState) => BoardState, persist?: boolean) => void;
    flushPendingBoardSave: () => Promise<void>;
    requestFocus: (widgetId: string, targetZoom?: number) => void;
    startDrawingFromWidget: () => void;
  }

  export interface BoardPageProps {
    boardIdOverride?: string;
    titleOverride?: string;
    backTo?: string;
    backLabel?: string;
    headerMeta?: ReactNode;
    slug?: string;
    assetBaseUrl?: string;
    extraOverflowItems?: AppShellOverflowItem[];
    loadBoardOverride?: () => Promise<BoardState>;
    renderCustomWidget?: (
      widget: Widget,
      ctx: { isInteractingBoard: boolean; onStartDrawing: () => void },
    ) => ReactNode;
    renderWidgetHeaderExtra?: (widget: Widget) => ReactNode;
    getWidgetOverflowItems?: (widget: Widget) => OverflowMenuItem[];
    renderBoardOverlay?: (ctx: BoardPagePluginContext) => ReactNode;
    renderExtraModals?: (ctx: BoardPagePluginContext) => ReactNode;
    mobilePopoverHeaderSummary?: ReactNode;
    renderMobileWidgetBadge?: (widget: Widget) => ReactNode;
    onSendChatIntent?: (params: {
      text?: string;
      audioBase64?: string;
      audioMimeType?: string;
    }) => Promise<void>;
    onSendPenIdleIntent?: (params: {
      sketchWidgetId: string;
      sketchRevision: number;
      imageBase64: string;
      imageMimeType: string;
    }) => Promise<void>;
    onCustomWsEvent?: (
      event: WsEvent,
      ctx: {
        setBoard: Dispatch<SetStateAction<BoardState | null>>;
        refreshBoard: () => Promise<void>;
      },
    ) => void;
    onBoardLoaded?: (board: BoardState) => void;
  }

  export function BoardPage(props: BoardPageProps): ReactNode;
}
