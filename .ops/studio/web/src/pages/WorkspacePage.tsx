import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import {
  Alert,
  Button,
  Chip,
  Dropdown,
  Label,
  ListBox,
  Popover,
  Separator,
  Skeleton,
  Spinner,
  Toolbar,
  toast,
} from "@heroui/react";
import {
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  Circle,
  ClipboardCheck,
  FileText,
  HelpCircle,
  MessageSquare,
  MoreHorizontal,
  PenLine,
  RefreshCw,
  Sparkles,
} from "lucide-react";
import type {
  AiChatWidget as AiChatWidgetType,
  ArchiveConfirmRequest,
  BoardState,
  BoardViewport,
  InkGroupWidget as InkGroupWidgetType,
  InteractiveWebWidget as InteractiveWebWidgetType,
  KnowledgeCardWidget as KnowledgeCardWidgetType,
  NodeWorkspaceResponse,
  PermissionRequestEvent,
  SketchStroke,
  SketchWidget as SketchWidgetType,
  SketchWidgetData,
  Widget,
  WidgetLayout,
  WidgetMasteryStatus,
  WsEvent,
} from "@shared/types";
import { AppShell, type AppShellOverflowItem } from "@/components/AppShell";
import {
  InfiniteBoard,
  type FocusWidgetRequest,
} from "@/components/canvas/InfiniteBoard";
import { InkGroupFrame, InkGroupMobileView } from "@/components/canvas/InkGroupFrame";
import type { BoardTool, StrokeWidthTier } from "@/components/canvas/PaletteWidget";
import { WidgetFrame, type OverflowMenuItem } from "@/components/canvas/WidgetFrame";
import { ArchiveModal } from "@/components/modals/ArchiveModal";
import { CollapsedCardsModal } from "@/components/modals/CollapsedCardsModal";
import { PermissionModal } from "@/components/modals/PermissionModal";
import { AiChatWidget } from "@/components/widgets/AiChatWidget";
import { InteractiveWebWidget } from "@/components/widgets/InteractiveWebWidget";
import { KnowledgeCardWidget } from "@/components/widgets/KnowledgeCardWidget";
import { NoteWidget } from "@/components/widgets/NoteWidget";
import { QuizWidget } from "@/components/widgets/QuizWidget";
import { SketchWidget } from "@/components/widgets/SketchWidget";
import { ApiError, api } from "@/lib/api";
import {
  getNodeStateChipColor,
  getNodeStateLabel,
  getObserveStateLabel,
  getWidgetTypeLabel,
} from "@/lib/labels";
import {
  boundsIntersect,
  computeStrokesBounds,
  renderInkGroupToPngDataUrl,
  renderSketchToPngDataUrl,
  shiftStroke,
  strokeHitByEraser,
  useIsDesktopBoard,
} from "@/lib/media";
import { useStudioSettings } from "@/lib/settings";
import { useStudioSocket } from "@/lib/ws";

type TeachingWidget = KnowledgeCardWidgetType | InteractiveWebWidgetType;

function isTeachingWidget(w: Widget): w is TeachingWidget {
  if (w.collapsed) return false;
  if (w.type === "interactive-web") return true;
  if (w.type === "knowledge-card" && w.data.variant !== "annotation") return true;
  return false;
}

function renderWidgetTypeIcon(type: Widget["type"], className: string) {
  switch (type) {
    case "ai-chat":
      return <MessageSquare className={className} aria-hidden="true" />;
    case "knowledge-card":
      return <BookOpen className={className} aria-hidden="true" />;
    case "interactive-web":
      return <Sparkles className={className} aria-hidden="true" />;
    case "ink-group":
    case "sketch":
      return <PenLine className={className} aria-hidden="true" />;
    case "quiz":
      return <ClipboardCheck className={className} aria-hidden="true" />;
    case "note":
      return <FileText className={className} aria-hidden="true" />;
  }
}

function findNextZ(widgets: Widget[]): number {
  return widgets.reduce((max, w) => Math.max(max, w.layout.z ?? 1), 1) + 1;
}

function packInkGroupFromBoardStrokes(
  id: string,
  title: string,
  boardStrokes: SketchStroke[],
  revision: number,
  z: number,
  createdAt: string,
  lastObservedRevision?: number,
): InkGroupWidgetType {
  const bounds = computeStrokesBounds(boardStrokes) ?? {
    minX: 448,
    minY: 48,
    maxX: 608,
    maxY: 168,
  };
  const pad = 16;
  const originX = Math.floor(bounds.minX - pad);
  const originY = Math.floor(bounds.minY - pad);
  const w = Math.max(96, Math.ceil(bounds.maxX - bounds.minX + pad * 2));
  const h = Math.max(96, Math.ceil(bounds.maxY - bounds.minY + pad * 2));
  const localStrokes = boardStrokes.map((st) => shiftStroke(st, -originX, -originY));
  const now = new Date().toISOString();
  return {
    id,
    type: "ink-group",
    title,
    layout: { x: originX, y: originY, w, h, z },
    createdAt,
    updatedAt: now,
    createdBy: "user",
    data: {
      strokes: localStrokes,
      revision,
      lastObservedRevision,
    },
  };
}

export function WorkspacePage() {
  const { slug = "", nodeId = "" } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const isDesktop = useIsDesktopBoard();
  const { settings } = useStudioSettings();

  const [workspace, setWorkspace] = useState<NodeWorkspaceResponse | null>(null);
  const [board, setBoard] = useState<BoardState | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [isStreaming, setIsStreaming] = useState(false);
  const [fullscreenWidgetId, setFullscreenWidgetId] = useState<string | null>(null);
  const [focusRequest, setFocusRequest] = useState<FocusWidgetRequest | null>(null);
  const [highlightWidgetId, setHighlightWidgetId] = useState<string | null>(null);
  const [activeMobileWidgetId, setActiveMobileWidgetId] = useState<string | null>(null);
  const [mobileNewWidgetIds, setMobileNewWidgetIds] = useState<Set<string>>(new Set());
  const [mobileSwitcherOpen, setMobileSwitcherOpen] = useState(false);
  const [isWidgetDragging, setIsWidgetDragging] = useState(false);
  const [selectedInkGroupId, setSelectedInkGroupId] = useState<string | null>(null);
  const [permissionRequest, setPermissionRequest] =
    useState<PermissionRequestEvent | null>(null);
  const [collapsedModalOpen, setCollapsedModalOpen] = useState(false);
  const [clarifyingWidgetId, setClarifyingWidgetId] = useState<string | null>(null);

  // Palette tool state
  const [activeTool, setActiveTool] = useState<BoardTool>("select");
  const [colorToken, setColorToken] = useState<string>("ink");
  const [sizeTier, setSizeTier] = useState<StrokeWidthTier>("medium");
  const [inkUndoCount, setInkUndoCount] = useState(0);
  const [inkRedoCount, setInkRedoCount] = useState(0);

  // Auto-test 3s countdown state
  const [countdownSec, setCountdownSec] = useState<number | null>(null);
  const [autoTestDismissedSig, setAutoTestDismissedSig] = useState<string | null>(null);
  const [autoTestTriggeredSig, setAutoTestTriggeredSig] = useState<string | null>(null);

  const boardRef = useRef<BoardState | null>(null);
  boardRef.current = board;
  const isStreamingRef = useRef<boolean>(false);
  isStreamingRef.current = isStreaming;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  const saveTimerRef = useRef<number | null>(null);
  const pendingSaveBoardRef = useRef<BoardState | null>(null);
  const highlightTimerRef = useRef<number | null>(null);
  const penIdleTimerRef = useRef<number | null>(null);
  const saveChainRef = useRef<Promise<void>>(Promise.resolve());
  const focusSeqRef = useRef<number>(0);
  const autoStartedRef = useRef(false);
  const inkUndoStackRef = useRef<InkGroupWidgetType[][]>([]);
  const inkRedoStackRef = useRef<InkGroupWidgetType[][]>([]);

  const roomKey = slug && nodeId ? `${slug}/${nodeId}` : null;

  const requestFocus = useCallback((widgetId: string, targetZoom?: number) => {
    focusSeqRef.current += 1;
    setFocusRequest({ widgetId, seq: focusSeqRef.current, targetZoom });
  }, []);

  const handleFocusHandled = useCallback(() => {
    setFocusRequest(null);
  }, []);

  const triggerHighlight = useCallback((widgetId: string | undefined) => {
    if (!widgetId) return;
    setHighlightWidgetId(widgetId);
    if (highlightTimerRef.current !== null) {
      window.clearTimeout(highlightTimerRef.current);
    }
    highlightTimerRef.current = window.setTimeout(() => {
      setHighlightWidgetId(null);
      highlightTimerRef.current = null;
    }, 900);
  }, []);

  const loadWorkspace = useCallback(async () => {
    if (!slug || !nodeId) return;
    setLoading(true);
    setError(null);
    try {
      const res = await api.getNodeWorkspace(slug, nodeId);
      setWorkspace(res);
      setBoard(res.board);
      const visible = res.board.widgets.filter((w) => !w.collapsed);
      const loadedTeaching = visible.filter(isTeachingWidget);
      if (
        loadedTeaching.length > 0 &&
        loadedTeaching.every((w) => w.data.masteryStatus === "understood")
      ) {
        setAutoTestDismissedSig(loadedTeaching.map((w) => w.id).sort().join(","));
      }
      const chatWidget = visible.find((w) => w.type === "ai-chat");
      setActiveMobileWidgetId(
        (prev) =>
          (prev && visible.some((w) => w.id === prev) ? prev : null) ??
          chatWidget?.id ??
          visible[0]?.id ??
          null,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载学习工作区失败，请重试。");
    } finally {
      setLoading(false);
    }
  }, [slug, nodeId]);

  useEffect(() => {
    autoStartedRef.current = false;
    setFullscreenWidgetId(null);
    setPermissionRequest(null);
    setSelectedInkGroupId(null);
    setMobileNewWidgetIds(new Set());
    setMobileSwitcherOpen(false);
    setCountdownSec(null);
    setAutoTestDismissedSig(null);
    setAutoTestTriggeredSig(null);
    inkUndoStackRef.current = [];
    inkRedoStackRef.current = [];
    setInkUndoCount(0);
    setInkRedoCount(0);
    void loadWorkspace();
    return () => {
      if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
      if (highlightTimerRef.current !== null) window.clearTimeout(highlightTimerRef.current);
      if (penIdleTimerRef.current !== null) window.clearTimeout(penIdleTimerRef.current);
    };
  }, [loadWorkspace]);

  // Auto-trigger enter_node once when coming from Roadmap ready node (?autoStart=1)
  useEffect(() => {
    if (!workspace || !board || autoStartedRef.current) return;
    if (searchParams.get("autoStart") !== "1") return;
    autoStartedRef.current = true;
    setSearchParams({}, { replace: true });

    const chatWidget = board.widgets.find(
      (w): w is AiChatWidgetType => w.type === "ai-chat",
    );
    const hasMessages = (chatWidget?.data.messages.length ?? 0) > 0;
    if (!hasMessages) {
      void api.sendIntent(slug, nodeId, { intent: "enter_node" }).catch((err) => {
        toast.danger(
          err instanceof Error ? err.message : "启动教练开讲失败，可直接输入问题开始。",
        );
      });
    }
  }, [workspace, board, searchParams, setSearchParams, slug, nodeId]);

  const cancelPendingBoardSave = useCallback(() => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    pendingSaveBoardRef.current = null;
  }, []);

  const commitBoardToServer = useCallback(
    (snapshot: BoardState): Promise<void> => {
      if (!slug || !nodeId) return Promise.resolve();
      const run = async () => {
        try {
          const expectedRevision = boardRef.current?.revision ?? snapshot.revision;
          const res = await api.updateBoard(slug, nodeId, {
            expectedRevision,
            viewport: snapshot.viewport,
            widgets: snapshot.widgets,
          });
          if (boardRef.current) {
            boardRef.current = {
              ...boardRef.current,
              revision: res.board.revision,
              updatedAt: res.board.updatedAt,
            };
          }
          setBoard((curr) =>
            curr
              ? {
                  ...curr,
                  revision: res.board.revision,
                  updatedAt: res.board.updatedAt,
                }
              : res.board,
          );
        } catch (err) {
          if (
            err instanceof ApiError &&
            err.status === 409 &&
            typeof err.body === "object" &&
            err.body !== null &&
            "board" in err.body
          ) {
            const latest = (err.body as { board: BoardState }).board;
            boardRef.current = latest;
            setBoard(latest);
          }
        }
      };
      const chained = saveChainRef.current.then(run, run);
      saveChainRef.current = chained;
      return chained;
    },
    [slug, nodeId],
  );

  const flushPendingBoardSave = useCallback(async () => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const pending = pendingSaveBoardRef.current;
    pendingSaveBoardRef.current = null;
    if (pending) {
      await commitBoardToServer(pending);
    }
  }, [commitBoardToServer]);

  const scheduleBoardSave = useCallback(
    (nextBoard: BoardState) => {
      if (!slug || !nodeId) return;
      pendingSaveBoardRef.current = nextBoard;
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null;
        const snapshot = pendingSaveBoardRef.current;
        pendingSaveBoardRef.current = null;
        if (snapshot) {
          void commitBoardToServer(snapshot);
        }
      }, 360);
    },
    [slug, nodeId, commitBoardToServer],
  );

  const mutateBoard = useCallback(
    (updater: (prev: BoardState) => BoardState, persist = true) => {
      const current = boardRef.current;
      if (current) {
        const next = updater(current);
        boardRef.current = next;
        setBoard(next);
        if (persist) scheduleBoardSave(next);
        return;
      }
      setBoard((prev) => {
        if (!prev) return prev;
        const next = updater(prev);
        if (persist) scheduleBoardSave(next);
        return next;
      });
    },
    [scheduleBoardSave],
  );

  const cancelPenIdleTimer = useCallback(() => {
    if (penIdleTimerRef.current !== null) {
      window.clearTimeout(penIdleTimerRef.current);
      penIdleTimerRef.current = null;
    }
  }, []);

  // Schedule pen-idle auto-observe for an ink-group widget using configured delay
  const scheduleInkPenIdleObserve = useCallback(
    (inkWidgetId: string, expectedRevision: number) => {
      cancelPenIdleTimer();
      if (!settingsRef.current.autoObserveOnPenIdle || !slug || !nodeId) return;

      const delay = Math.max(1000, settingsRef.current.penIdleDelayMs || 3000);
      penIdleTimerRef.current = window.setTimeout(async () => {
        penIdleTimerRef.current = null;
        if (!settingsRef.current.autoObserveOnPenIdle || isStreamingRef.current) return;
        const current = boardRef.current;
        if (!current) return;
        const target = current.widgets.find(
          (w): w is InkGroupWidgetType => w.id === inkWidgetId && w.type === "ink-group",
        );
        if (!target || target.data.strokes.length === 0) return;
        if (target.data.revision < expectedRevision) return;
        if ((target.data.lastObservedRevision ?? 0) >= target.data.revision) return;

        const png = renderInkGroupToPngDataUrl(
          target.data.strokes,
          target.layout.w,
          target.layout.h,
          "light",
        );
        if (!png) return;

        try {
          await flushPendingBoardSave();
          await api.sendIntent(slug, nodeId, {
            intent: "pen_idle_observe",
            sketchWidgetId: target.id,
            sketchRevision: target.data.revision,
            imageBase64: png,
            imageMimeType: "image/png",
          });
        } catch {
          // Silent background observe must never interrupt user flow
        }
      }, delay);
    },
    [slug, nodeId, cancelPenIdleTimer, flushPendingBoardSave],
  );

  // WebSocket event handler
  const handleWsEvent = useCallback(
    (event: WsEvent) => {
      switch (event.type) {
        case "board_patch": {
          if (event.roomKey !== roomKey) return;
          cancelPendingBoardSave();
          const prevBoard = boardRef.current;
          const prevIds = new Set((prevBoard?.widgets ?? []).map((w) => w.id));
          const prevChat = prevBoard?.widgets.find(
            (w): w is AiChatWidgetType => w.type === "ai-chat",
          );
          const inFlightMsgs =
            prevChat?.data.messages.filter((m) => m.streaming) ?? [];

          const mergedBoard: BoardState =
            inFlightMsgs.length === 0
              ? event.board
              : {
                  ...event.board,
                  widgets: event.board.widgets.map((w) => {
                    if (w.type !== "ai-chat") return w;
                    const existingIds = new Set(w.data.messages.map((m) => m.id));
                    const missing = inFlightMsgs.filter((m) => !existingIds.has(m.id));
                    if (missing.length === 0) return w;
                    return {
                      ...w,
                      data: {
                        ...w.data,
                        messages: [...w.data.messages, ...missing],
                      },
                    };
                  }),
                };

          setBoard(mergedBoard);
          if (event.focusWidgetId) {
            const focused = mergedBoard.widgets.find(
              (w) => w.id === event.focusWidgetId && !w.collapsed,
            );
            if (focused) {
              requestFocus(event.focusWidgetId);
              if (!isDesktop && !prevIds.has(event.focusWidgetId)) {
                setMobileNewWidgetIds((curr) => {
                  const next = new Set(curr);
                  next.add(event.focusWidgetId!);
                  return next;
                });
                toast.info(`已生成：${focused.title}`);
              }
            }
          }
          if (event.highlightWidgetId) {
            triggerHighlight(event.highlightWidgetId);
          }
          break;
        }

        case "ai_turn_start": {
          if (event.roomKey !== roomKey || event.silent) return;
          setIsStreaming(true);
          const msgId = event.messageId ?? `msg-${event.turnId}`;
          setBoard((prev) => {
            if (!prev) return prev;
            return {
              ...prev,
              widgets: prev.widgets.map((w) => {
                if (w.type !== "ai-chat") return w;
                const exists = w.data.messages.some((m) => m.id === msgId);
                return {
                  ...w,
                  data: {
                    ...w.data,
                    activeTurnId: event.turnId,
                    messages: exists
                      ? w.data.messages
                      : [
                          ...w.data.messages,
                          {
                            id: msgId,
                            role: "assistant",
                            text: "",
                            createdAt: new Date().toISOString(),
                            intent: event.intent,
                            streaming: true,
                            toolEvents: [],
                          },
                        ],
                  },
                };
              }),
            };
          });
          break;
        }

        case "ai_chunk": {
          if (event.roomKey !== roomKey) return;
          setIsStreaming(true);
          setBoard((prev) => {
            if (!prev) return prev;
            return {
              ...prev,
              widgets: prev.widgets.map((w) => {
                if (w.type !== "ai-chat") return w;
                const found = w.data.messages.some((m) => m.id === event.messageId);
                const messages = found
                  ? w.data.messages.map((m) =>
                      m.id === event.messageId
                        ? { ...m, text: event.fullText, streaming: true }
                        : m,
                    )
                  : [
                      ...w.data.messages,
                      {
                        id: event.messageId,
                        role: "assistant" as const,
                        text: event.fullText,
                        createdAt: new Date().toISOString(),
                        streaming: true,
                        toolEvents: [],
                      },
                    ];
                return { ...w, data: { ...w.data, messages } };
              }),
            };
          });
          break;
        }

        case "ai_tool_event": {
          if (event.roomKey !== roomKey) return;
          setBoard((prev) => {
            if (!prev) return prev;
            return {
              ...prev,
              widgets: prev.widgets.map((w) => {
                if (w.type !== "ai-chat") return w;
                const messages = [...w.data.messages];
                const lastAssistantIdx = [...messages]
                  .reverse()
                  .findIndex((m) => m.role === "assistant");
                if (lastAssistantIdx === -1) return w;
                const idx = messages.length - 1 - lastAssistantIdx;
                const target = messages[idx];
                const prevTools = target.toolEvents ?? [];
                const exists = prevTools.some((t) => t.id === event.tool.id);
                const nextTools = exists
                  ? prevTools.map((t) => (t.id === event.tool.id ? event.tool : t))
                  : [...prevTools, event.tool];
                messages[idx] = { ...target, toolEvents: nextTools };
                return { ...w, data: { ...w.data, messages } };
              }),
            };
          });
          break;
        }

        case "ai_turn_end": {
          if (event.roomKey !== roomKey) return;
          if (!event.silent) {
            setIsStreaming(false);
            setClarifyingWidgetId(null);
          }
          if (event.error) {
            toast.danger(event.error);
          }
          setBoard((prev) => {
            if (!prev) return prev;
            return {
              ...prev,
              widgets: prev.widgets.map((w) => {
                if (w.type !== "ai-chat") return w;
                return {
                  ...w,
                  data: {
                    ...w.data,
                    activeTurnId: null,
                    messages: w.data.messages.map((m) =>
                      !event.messageId || m.id === event.messageId
                        ? { ...m, streaming: false }
                        : m,
                    ),
                  },
                };
              }),
            };
          });
          break;
        }

        case "observe_status": {
          if (event.roomKey !== roomKey) return;
          setBoard((prev) => {
            if (!prev) return prev;
            return {
              ...prev,
              widgets: prev.widgets.map((w) => {
                if (w.type === "ai-chat") {
                  return {
                    ...w,
                    data: { ...w.data, observeState: event.state },
                  };
                }
                if (
                  (w.type === "sketch" || w.type === "ink-group") &&
                  event.sketchWidgetId === w.id &&
                  typeof event.revision === "number" &&
                  (event.state === "seen" || event.state === "annotated")
                ) {
                  return {
                    ...w,
                    data: { ...w.data, lastObservedRevision: event.revision },
                  };
                }
                return w;
              }),
            };
          });
          break;
        }

        case "archive_proposal": {
          if (event.roomKey !== roomKey) return;
          setBoard((prev) =>
            prev ? { ...prev, pendingArchive: event.proposal } : prev,
          );
          break;
        }

        case "archive_committed": {
          if (event.roomKey !== roomKey) return;
          setWorkspace((prev) => (prev ? { ...prev, node: event.node } : prev));
          setBoard((prev) => (prev ? { ...prev, pendingArchive: null } : prev));
          toast.success("已归档笔记并点亮节点");
          void loadWorkspace();
          break;
        }

        case "permission_request": {
          if (event.roomKey !== roomKey && event.roomKey !== "global") return;
          setPermissionRequest(event.request);
          break;
        }

        case "permission_resolved": {
          if (event.roomKey !== roomKey && event.roomKey !== "global") return;
          setPermissionRequest((curr) =>
            curr && curr.requestId === event.requestId ? null : curr,
          );
          break;
        }

        case "error": {
          if (!event.roomKey || event.roomKey === roomKey) {
            toast.danger(event.message);
          }
          break;
        }
      }
    },
    [
      roomKey,
      isDesktop,
      cancelPendingBoardSave,
      requestFocus,
      triggerHighlight,
      loadWorkspace,
    ],
  );

  useStudioSocket(roomKey, handleWsEvent);

  const visibleWidgets = useMemo(
    () => (board?.widgets ?? []).filter((w) => !w.collapsed),
    [board?.widgets],
  );

  const collapsedWidgets = useMemo(
    () => (board?.widgets ?? []).filter((w) => Boolean(w.collapsed)),
    [board?.widgets],
  );

  const aiChatWidget = useMemo(
    () =>
      visibleWidgets.find((w): w is AiChatWidgetType => w.type === "ai-chat") ?? null,
    [visibleWidgets],
  );

  const teachingWidgets = useMemo(
    () => visibleWidgets.filter(isTeachingWidget),
    [visibleWidgets],
  );

  const understoodCount = useMemo(
    () => teachingWidgets.filter((w) => w.data.masteryStatus === "understood").length,
    [teachingWidgets],
  );

  const teachingSignature = useMemo(
    () => teachingWidgets.map((w) => w.id).sort().join(","),
    [teachingWidgets],
  );

  const hasActiveQuiz = useMemo(
    () => visibleWidgets.some((w) => w.type === "quiz"),
    [visibleWidgets],
  );

  const allUnderstood =
    teachingWidgets.length > 0 && understoodCount === teachingWidgets.length;

  const handleStartTest = useCallback(async () => {
    if (!slug || !nodeId || isStreamingRef.current) return;
    cancelPenIdleTimer();
    setCountdownSec(null);
    setAutoTestTriggeredSig(teachingSignature);
    const targetLevel = workspace && workspace.node.effectiveLevel >= 2 ? 3 : 2;
    try {
      await flushPendingBoardSave();
      await api.sendIntent(slug, nodeId, { intent: "start_test", targetLevel });
    } catch (err) {
      toast.danger(err instanceof Error ? err.message : "开始测试失败，请稍后重试。");
    }
  }, [slug, nodeId, teachingSignature, workspace, cancelPenIdleTimer, flushPendingBoardSave]);

  // Auto-test 3s countdown when ALL active teaching widgets reach "understood"
  useEffect(() => {
    const shouldCountdown =
      allUnderstood &&
      !hasActiveQuiz &&
      !isStreaming &&
      !board?.pendingArchive &&
      autoTestDismissedSig !== teachingSignature &&
      autoTestTriggeredSig !== teachingSignature;

    if (!shouldCountdown) {
      setCountdownSec(null);
      return;
    }

    setCountdownSec(3);
    const interval = window.setInterval(() => {
      setCountdownSec((prev) => {
        if (prev === null) return null;
        if (prev <= 1) {
          window.clearInterval(interval);
          void handleStartTest();
          return null;
        }
        return prev - 1;
      });
    }, 1000);

    return () => window.clearInterval(interval);
  }, [
    allUnderstood,
    hasActiveQuiz,
    isStreaming,
    board?.pendingArchive,
    autoTestDismissedSig,
    autoTestTriggeredSig,
    teachingSignature,
    handleStartTest,
  ]);

  // Ink undo/redo helpers
  const snapshotInkGroups = useCallback(() => {
    const currentGroups = (boardRef.current?.widgets ?? []).filter(
      (w): w is InkGroupWidgetType => w.type === "ink-group",
    );
    inkUndoStackRef.current = [
      ...inkUndoStackRef.current.slice(-24),
      structuredClone(currentGroups),
    ];
    inkRedoStackRef.current = [];
    setInkUndoCount(inkUndoStackRef.current.length);
    setInkRedoCount(0);
  }, []);

  const handleUndoInk = useCallback(() => {
    const prevSnapshot = inkUndoStackRef.current.pop();
    if (!prevSnapshot) return;
    const currentGroups = (boardRef.current?.widgets ?? []).filter(
      (w): w is InkGroupWidgetType => w.type === "ink-group",
    );
    inkRedoStackRef.current.push(structuredClone(currentGroups));
    setInkUndoCount(inkUndoStackRef.current.length);
    setInkRedoCount(inkRedoStackRef.current.length);
    setSelectedInkGroupId(null);
    mutateBoard((prev) => ({
      ...prev,
      widgets: [...prev.widgets.filter((w) => w.type !== "ink-group"), ...prevSnapshot],
    }));
  }, [mutateBoard]);

  const handleRedoInk = useCallback(() => {
    const nextSnapshot = inkRedoStackRef.current.pop();
    if (!nextSnapshot) return;
    const currentGroups = (boardRef.current?.widgets ?? []).filter(
      (w): w is InkGroupWidgetType => w.type === "ink-group",
    );
    inkUndoStackRef.current.push(structuredClone(currentGroups));
    setInkUndoCount(inkUndoStackRef.current.length);
    setInkRedoCount(inkRedoStackRef.current.length);
    setSelectedInkGroupId(null);
    mutateBoard((prev) => ({
      ...prev,
      widgets: [...prev.widgets.filter((w) => w.type !== "ink-group"), ...nextSnapshot],
    }));
  }, [mutateBoard]);

  const handleClearAllInk = useCallback(() => {
    snapshotInkGroups();
    setSelectedInkGroupId(null);
    mutateBoard((prev) => ({
      ...prev,
      widgets: prev.widgets.filter((w) => w.type !== "ink-group"),
    }));
    toast.info("已清空全部手绘");
  }, [snapshotInkGroups, mutateBoard]);

  // Background freehand stroke -> auto-cluster into ink-group (+48px padded bbox)
  const handleBackgroundStrokeComplete = useCallback(
    (boardStroke: SketchStroke) => {
      const current = boardRef.current;
      const strokeBounds = computeStrokesBounds([boardStroke]);
      if (!current || !strokeBounds) return;
      snapshotInkGroups();

      const inkGroups = current.widgets.filter(
        (w): w is InkGroupWidgetType => w.type === "ink-group" && !w.collapsed,
      );
      const matching = inkGroups.filter((grp) =>
        boundsIntersect(
          strokeBounds,
          {
            minX: grp.layout.x,
            minY: grp.layout.y,
            maxX: grp.layout.x + grp.layout.w,
            maxY: grp.layout.y + grp.layout.h,
          },
          48,
        ),
      );

      let targetGroupId: string;
      let nextRevision: number;
      let nextWidgets: Widget[];

      if (matching.length === 0) {
        targetGroupId = `ink-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
        nextRevision = 1;
        const created = packInkGroupFromBoardStrokes(
          targetGroupId,
          `手绘笔记 ${inkGroups.length + 1}`,
          [boardStroke],
          1,
          findNextZ(current.widgets),
          new Date().toISOString(),
        );
        nextWidgets = [...current.widgets, created];
      } else {
        const primary = matching[0];
        const matchedIds = new Set(matching.map((m) => m.id));
        const allBoardStrokes: SketchStroke[] = [];
        let maxRev = 0;
        let maxObservedRev = 0;

        for (const grp of matching) {
          maxRev = Math.max(maxRev, grp.data.revision ?? 0);
          maxObservedRev = Math.max(maxObservedRev, grp.data.lastObservedRevision ?? 0);
          for (const st of grp.data.strokes) {
            allBoardStrokes.push(shiftStroke(st, grp.layout.x, grp.layout.y));
          }
        }
        allBoardStrokes.push(boardStroke);

        targetGroupId = primary.id;
        nextRevision = maxRev + 1;
        const merged = packInkGroupFromBoardStrokes(
          primary.id,
          primary.title,
          allBoardStrokes,
          nextRevision,
          Math.max(primary.layout.z, findNextZ(current.widgets) - 1),
          primary.createdAt,
          maxObservedRev,
        );
        nextWidgets = [
          ...current.widgets.filter((w) => !matchedIds.has(w.id)),
          merged,
        ];
      }

      const nextBoard: BoardState = { ...current, widgets: nextWidgets };
      boardRef.current = nextBoard;
      setBoard(nextBoard);
      scheduleBoardSave(nextBoard);
      scheduleInkPenIdleObserve(targetGroupId, nextRevision);
    },
    [snapshotInkGroups, scheduleBoardSave, scheduleInkPenIdleObserve],
  );

  const handleBackgroundErasePath = useCallback(
    (eraserPath: [number, number][]) => {
      const current = boardRef.current;
      if (!current) return;
      const hasHit = current.widgets.some(
        (w) =>
          w.type === "ink-group" &&
          w.data.strokes.some((st) =>
            strokeHitByEraser(st, eraserPath, w.layout.x, w.layout.y, 18),
          ),
      );
      if (!hasHit) return;

      snapshotInkGroups();
      mutateBoard((prev) => {
        const nextWidgets: Widget[] = [];
        for (const w of prev.widgets) {
          if (w.type !== "ink-group") {
            nextWidgets.push(w);
            continue;
          }
          const remaining = w.data.strokes.filter(
            (st) => !strokeHitByEraser(st, eraserPath, w.layout.x, w.layout.y, 18),
          );
          if (remaining.length === w.data.strokes.length) {
            nextWidgets.push(w);
          } else if (remaining.length > 0) {
            const boardStrokes = remaining.map((st) =>
              shiftStroke(st, w.layout.x, w.layout.y),
            );
            nextWidgets.push(
              packInkGroupFromBoardStrokes(
                w.id,
                w.title,
                boardStrokes,
                (w.data.revision ?? 0) + 1,
                w.layout.z,
                w.createdAt,
                w.data.lastObservedRevision,
              ),
            );
          }
        }
        return { ...prev, widgets: nextWidgets };
      });
    },
    [snapshotInkGroups, mutateBoard],
  );

  const handleSplitInkGroup = useCallback(
    (widgetId: string) => {
      const current = boardRef.current;
      const target = current?.widgets.find(
        (w): w is InkGroupWidgetType => w.id === widgetId && w.type === "ink-group",
      );
      if (!target || target.data.strokes.length < 2) return;
      snapshotInkGroups();

      const boardStrokes = target.data.strokes.map((st) =>
        shiftStroke(st, target.layout.x, target.layout.y),
      );
      const mid = Math.ceil(boardStrokes.length / 2);
      const firstHalf = boardStrokes.slice(0, mid);
      const secondHalf = boardStrokes.slice(mid);

      mutateBoard((prev) => {
        const z = findNextZ(prev.widgets);
        const now = new Date().toISOString();
        const grpA = packInkGroupFromBoardStrokes(
          target.id,
          target.title,
          firstHalf,
          (target.data.revision ?? 0) + 1,
          z,
          target.createdAt,
        );
        const grpB = packInkGroupFromBoardStrokes(
          `ink-${Date.now().toString(36)}-s`,
          `手绘笔记 ${prev.widgets.filter((w) => w.type === "ink-group").length + 1}`,
          secondHalf,
          1,
          z + 1,
          now,
        );
        return {
          ...prev,
          widgets: [...prev.widgets.filter((w) => w.id !== target.id), grpA, grpB],
        };
      });
      setSelectedInkGroupId(null);
      toast.success("已拆分为独立手绘组件");
    },
    [snapshotInkGroups, mutateBoard],
  );

  const handleLassoMerge = useCallback(
    (groupIds: string[]) => {
      if (groupIds.length < 2) return;
      snapshotInkGroups();
      const idSet = new Set(groupIds);
      mutateBoard((prev) => {
        const targets = prev.widgets.filter(
          (w): w is InkGroupWidgetType => w.type === "ink-group" && idSet.has(w.id),
        );
        if (targets.length < 2) return prev;
        const primary = targets[0];
        const allBoardStrokes: SketchStroke[] = [];
        let maxRev = 0;
        for (const grp of targets) {
          maxRev = Math.max(maxRev, grp.data.revision ?? 0);
          for (const st of grp.data.strokes) {
            allBoardStrokes.push(shiftStroke(st, grp.layout.x, grp.layout.y));
          }
        }
        const merged = packInkGroupFromBoardStrokes(
          primary.id,
          primary.title,
          allBoardStrokes,
          maxRev + 1,
          findNextZ(prev.widgets),
          primary.createdAt,
        );
        return {
          ...prev,
          widgets: [...prev.widgets.filter((w) => !idSet.has(w.id)), merged],
        };
      });
      toast.success("已合并选中的手绘组件");
    },
    [snapshotInkGroups, mutateBoard],
  );

  const handleLassoSplit = useCallback(
    (matchedByGroup: Record<string, string[]>) => {
      const current = boardRef.current;
      if (!current) return;
      snapshotInkGroups();

      const extractedBoardStrokes: SketchStroke[] = [];
      const nextWidgets: Widget[] = [];

      for (const w of current.widgets) {
        if (w.type !== "ink-group" || !matchedByGroup[w.id]) {
          nextWidgets.push(w);
          continue;
        }
        const picked = new Set(matchedByGroup[w.id]);
        const kept: SketchStroke[] = [];
        for (const st of w.data.strokes) {
          if (picked.has(st.id)) {
            extractedBoardStrokes.push(shiftStroke(st, w.layout.x, w.layout.y));
          } else {
            kept.push(shiftStroke(st, w.layout.x, w.layout.y));
          }
        }
        if (kept.length > 0) {
          nextWidgets.push(
            packInkGroupFromBoardStrokes(
              w.id,
              w.title,
              kept,
              (w.data.revision ?? 0) + 1,
              w.layout.z,
              w.createdAt,
            ),
          );
        }
      }

      let createdId: string | null = null;
      if (extractedBoardStrokes.length > 0) {
        const newGrp = packInkGroupFromBoardStrokes(
          `ink-${Date.now().toString(36)}-l`,
          `手绘笔记 ${current.widgets.filter((w) => w.type === "ink-group").length + 1}`,
          extractedBoardStrokes,
          1,
          findNextZ(current.widgets),
          new Date().toISOString(),
        );
        nextWidgets.push(newGrp);
        createdId = newGrp.id;
      }

      const nextBoard: BoardState = { ...current, widgets: nextWidgets };
      boardRef.current = nextBoard;
      setBoard(nextBoard);
      scheduleBoardSave(nextBoard);
      if (createdId) {
        setSelectedInkGroupId(createdId);
      }
      toast.success("已拆分为新组件");
    },
    [snapshotInkGroups, scheduleBoardSave],
  );

  // Add mobile ink-group scratchpad when on <768px phone
  const handleAddMobileInk = useCallback(() => {
    const id = `ink-${Date.now().toString(36)}`;
    const now = new Date().toISOString();
    mutateBoard((prev) => {
      const count = prev.widgets.filter((w) => w.type === "ink-group").length;
      const newInk: InkGroupWidgetType = {
        id,
        type: "ink-group",
        title: `手绘笔记 ${count + 1}`,
        layout: { x: 448, y: 24, w: 560, h: 400, z: findNextZ(prev.widgets) },
        createdAt: now,
        updatedAt: now,
        createdBy: "user",
        data: { strokes: [], revision: 0 },
      };
      return { ...prev, widgets: [...prev.widgets, newInk] };
    });
    setActiveMobileWidgetId(id);
  }, [mutateBoard]);

  const handleBringToFront = useCallback(
    (widgetId: string) => {
      mutateBoard(
        (prev) => {
          const maxZ = prev.widgets.reduce((m, w) => Math.max(m, w.layout.z ?? 1), 1);
          const target = prev.widgets.find((w) => w.id === widgetId);
          if (!target || target.layout.z === maxZ) return prev;
          return {
            ...prev,
            widgets: prev.widgets.map((w) =>
              w.id === widgetId ? { ...w, layout: { ...w.layout, z: maxZ + 1 } } : w,
            ),
          };
        },
        false,
      );
    },
    [mutateBoard],
  );

  const handleLayoutChange = useCallback(
    (widgetId: string, nextLayout: WidgetLayout) => {
      mutateBoard((prev) => {
        const maxZ = prev.widgets.reduce((m, w) => Math.max(m, w.layout.z ?? 1), 1);
        return {
          ...prev,
          widgets: prev.widgets.map((w) => {
            if (w.id !== widgetId) return w;
            const preservedZ = w.layout.z >= maxZ ? w.layout.z : maxZ + 1;
            return {
              ...w,
              layout: {
                ...nextLayout,
                z: Math.max(preservedZ, nextLayout.z ?? 1),
              },
              updatedAt: new Date().toISOString(),
            };
          }),
        };
      });
    },
    [mutateBoard],
  );

  const handleInkLayoutCommit = useCallback(
    (widgetId: string, nextLayout: WidgetLayout, scaledStrokes?: SketchStroke[]) => {
      mutateBoard((prev) => {
        const maxZ = prev.widgets.reduce((m, w) => Math.max(m, w.layout.z ?? 1), 1);
        return {
          ...prev,
          widgets: prev.widgets.map((w) => {
            if (w.id !== widgetId || w.type !== "ink-group") return w;
            const preservedZ = w.layout.z >= maxZ ? w.layout.z : maxZ + 1;
            return {
              ...w,
              layout: { ...nextLayout, z: Math.max(preservedZ, nextLayout.z ?? 1) },
              data: scaledStrokes
                ? {
                    ...w.data,
                    strokes: scaledStrokes,
                    revision: (w.data.revision ?? 0) + 1,
                  }
                : w.data,
              updatedAt: new Date().toISOString(),
            };
          }),
        };
      });
    },
    [mutateBoard],
  );

  const handleUpdateInkData = useCallback(
    (widgetId: string, nextData: InkGroupWidgetType["data"]) => {
      mutateBoard((prev) => ({
        ...prev,
        widgets: prev.widgets.map((w) =>
          w.id === widgetId && w.type === "ink-group"
            ? { ...w, data: nextData, updatedAt: new Date().toISOString() }
            : w,
        ),
      }));
      scheduleInkPenIdleObserve(widgetId, nextData.revision);
    },
    [mutateBoard, scheduleInkPenIdleObserve],
  );

  const handleViewportCommit = useCallback(
    (viewport: BoardViewport) => {
      mutateBoard((prev) => ({ ...prev, viewport }));
    },
    [mutateBoard],
  );

  const handleRemoveWidget = useCallback(
    (widgetId: string) => {
      mutateBoard((prev) => ({
        ...prev,
        widgets: prev.widgets.filter((w) => w.id !== widgetId),
      }));
      if (fullscreenWidgetId === widgetId) setFullscreenWidgetId(null);
      if (selectedInkGroupId === widgetId) setSelectedInkGroupId(null);
      if (activeMobileWidgetId === widgetId) {
        setActiveMobileWidgetId(aiChatWidget?.id ?? null);
      }
    },
    [
      mutateBoard,
      fullscreenWidgetId,
      selectedInkGroupId,
      activeMobileWidgetId,
      aiChatWidget?.id,
    ],
  );

  const handleRestoreCollapsed = useCallback(
    (widgetId: string) => {
      mutateBoard((prev) => ({
        ...prev,
        widgets: prev.widgets.map((w) =>
          w.id === widgetId
            ? {
                ...w,
                collapsed: false,
                layout: { ...w.layout, z: findNextZ(prev.widgets) },
              }
            : w,
        ),
      }));
      setCollapsedModalOpen(false);
      requestFocus(widgetId);
      triggerHighlight(widgetId);
    },
    [mutateBoard, requestFocus, triggerHighlight],
  );

  // Teaching widget mastery actions (✓ 懂了 / ? 没懂)
  const handleSetMastery = useCallback(
    (widget: TeachingWidget, nextStatus: WidgetMasteryStatus) => {
      if (nextStatus === "understood") {
        setAutoTestDismissedSig(null);
        mutateBoard((prev) => ({
          ...prev,
          widgets: prev.widgets.map((w) => {
            if (w.id !== widget.id) return w;
            if (w.type === "knowledge-card") {
              return {
                ...w,
                data: { ...w.data, masteryStatus: "understood" },
                updatedAt: new Date().toISOString(),
              };
            }
            if (w.type === "interactive-web") {
              return {
                ...w,
                data: { ...w.data, masteryStatus: "understood" },
                updatedAt: new Date().toISOString(),
              };
            }
            return w;
          }),
        }));
        return;
      }

      if (nextStatus === "confused") {
        if (isStreamingRef.current) {
          toast.info("教练正在回复中，请稍候片刻再点。");
          return;
        }
        const prevStatus = widget.data.masteryStatus;
        const prevClarifyCount = widget.data.clarifyCount;
        const attempt = (prevClarifyCount ?? 0) + 1;
        setClarifyingWidgetId(widget.id);
        cancelPenIdleTimer();
        cancelPendingBoardSave();
        mutateBoard(
          (prev) => ({
            ...prev,
            widgets: prev.widgets.map((w) => {
              if (w.id !== widget.id) return w;
              if (w.type === "knowledge-card") {
                return {
                  ...w,
                  data: { ...w.data, masteryStatus: "confused", clarifyCount: attempt },
                  updatedAt: new Date().toISOString(),
                };
              }
              if (w.type === "interactive-web") {
                return {
                  ...w,
                  data: { ...w.data, masteryStatus: "confused", clarifyCount: attempt },
                  updatedAt: new Date().toISOString(),
                };
              }
              return w;
            }),
          }),
          false,
        );
        void api
          .sendIntent(slug, nodeId, {
            intent: "clarify_widget",
            widgetId: widget.id,
            clarifyAttempt: attempt,
          })
          .catch((err) => {
            setClarifyingWidgetId(null);
            mutateBoard(
              (prev) => ({
                ...prev,
                widgets: prev.widgets.map((w) => {
                  if (w.id !== widget.id) return w;
                  if (w.type === "knowledge-card") {
                    return {
                      ...w,
                      data: {
                        ...w.data,
                        masteryStatus: prevStatus,
                        clarifyCount: prevClarifyCount,
                      },
                    };
                  }
                  if (w.type === "interactive-web") {
                    return {
                      ...w,
                      data: {
                        ...w.data,
                        masteryStatus: prevStatus,
                        clarifyCount: prevClarifyCount,
                      },
                    };
                  }
                  return w;
                }),
              }),
              false,
            );
            toast.danger(
              err instanceof Error ? err.message : "请求重新讲解失败，请稍后重试。",
            );
          });
      }
    },
    [mutateBoard, cancelPenIdleTimer, cancelPendingBoardSave, slug, nodeId],
  );

  const handleSketchChange = useCallback(
    (widgetId: string, nextData: SketchWidgetData) => {
      mutateBoard((prev) => ({
        ...prev,
        widgets: prev.widgets.map((w) =>
          w.id === widgetId && w.type === "sketch"
            ? { ...w, data: nextData, updatedAt: new Date().toISOString() }
            : w,
        ),
      }));
    },
    [mutateBoard],
  );

  const handleLegacyPenIdle = useCallback(
    (widgetId: string, revision: number, pngBase64: string) => {
      if (!slug || !nodeId || !settingsRef.current.autoObserveOnPenIdle || isStreamingRef.current)
        return;
      void api
        .sendIntent(slug, nodeId, {
          intent: "pen_idle_observe",
          sketchWidgetId: widgetId,
          sketchRevision: revision,
          imageBase64: pngBase64,
          imageMimeType: "image/png",
        })
        .catch(() => {
          // Silent observe
        });
    },
    [slug, nodeId],
  );

  const handleSendMessage = async (text: string) => {
    cancelPenIdleTimer();
    const now = new Date().toISOString();
    mutateBoard(
      (prev) => ({
        ...prev,
        widgets: prev.widgets.map((w) =>
          w.type === "ai-chat"
            ? {
                ...w,
                data: {
                  ...w.data,
                  messages: [
                    ...w.data.messages,
                    { id: `user-${Date.now()}`, role: "user", text, createdAt: now },
                  ],
                },
              }
            : w,
        ),
      }),
      false,
    );
    await api.sendIntent(slug, nodeId, { intent: "chat", text });
  };

  const handleSendVoice = async (audioBase64: string, mimeType: string) => {
    cancelPenIdleTimer();
    const now = new Date().toISOString();
    mutateBoard(
      (prev) => ({
        ...prev,
        widgets: prev.widgets.map((w) =>
          w.type === "ai-chat"
            ? {
                ...w,
                data: {
                  ...w.data,
                  messages: [
                    ...w.data.messages,
                    {
                      id: `voice-${Date.now()}`,
                      role: "user",
                      text: "已发送一段语音提问",
                      createdAt: now,
                      attachments: [{ kind: "audio", mimeType }],
                    },
                  ],
                },
              }
            : w,
        ),
      }),
      false,
    );
    await api.sendIntent(slug, nodeId, {
      intent: "chat",
      audioBase64,
      audioMimeType: mimeType,
    });
  };

  const handleQuickAction = async (kind: "advanced" | "review") => {
    if (isStreamingRef.current) return;
    cancelPenIdleTimer();
    try {
      if (kind === "advanced") {
        await api.sendIntent(slug, nodeId, {
          intent: "challenge_advanced",
          targetLevel: 3,
        });
      } else {
        await api.sendIntent(slug, nodeId, {
          intent: "start_test",
          targetLevel: workspace?.node.effectiveLevel === 3 ? 3 : 2,
        });
      }
      if (!isDesktop && aiChatWidget) {
        setActiveMobileWidgetId(aiChatWidget.id);
      }
    } catch (err) {
      toast.danger(err instanceof Error ? err.message : "发起请求失败，请稍后重试。");
    }
  };

  const handleCancelTurn = async () => {
    await api.cancelTurn(slug, nodeId);
    setIsStreaming(false);
    setClarifyingWidgetId(null);
  };

  const handleTelemetry = useCallback(
    (widgetId: string, state: Record<string, unknown>) => {
      if (!slug || !nodeId) return;
      const run = async () => {
        try {
          const res = await api.sendWidgetTelemetry(slug, nodeId, { widgetId, state });
          if (boardRef.current && res.board.revision > boardRef.current.revision) {
            boardRef.current = {
              ...boardRef.current,
              revision: res.board.revision,
              updatedAt: res.board.updatedAt,
            };
          }
          setBoard((curr) =>
            curr && res.board.revision > curr.revision
              ? {
                  ...curr,
                  revision: res.board.revision,
                  updatedAt: res.board.updatedAt,
                }
              : curr,
          );
        } catch {
          // ignore transient telemetry failure
        }
      };
      saveChainRef.current = saveChainRef.current.then(run, run);
    },
    [slug, nodeId],
  );

  const handleStartDrawingFromQuiz = useCallback(
    (sketchWidgetId?: string) => {
      const current = boardRef.current;
      if (!isDesktop) {
        const existing = current?.widgets.find(
          (w) =>
            !w.collapsed &&
            (sketchWidgetId
              ? w.id === sketchWidgetId
              : w.type === "ink-group" || w.type === "sketch"),
        );
        if (existing) {
          setActiveMobileWidgetId(existing.id);
        } else {
          handleAddMobileInk();
        }
        return;
      }
      setActiveTool("pen");
      toast.info("已切换为画笔，可直接在白板空白处书写推导");
    },
    [isDesktop, handleAddMobileInk],
  );

  const handleFocusChat = useCallback(() => {
    const chat = boardRef.current?.widgets.find(
      (w) => w.type === "ai-chat" && !w.collapsed,
    );
    if (!chat) return;
    handleBringToFront(chat.id);
    requestFocus(chat.id, 1);
    triggerHighlight(chat.id);
  }, [handleBringToFront, requestFocus, triggerHighlight]);

  const handleSubmitQuiz = async (
    quizWidgetId: string,
    answers: Record<string, string>,
    linkedSketchId?: string,
  ) => {
    let imageBase64: string | undefined;
    const drawWidget = board?.widgets.find(
      (w): w is SketchWidgetType | InkGroupWidgetType =>
        !w.collapsed &&
        (w.type === "ink-group" || w.type === "sketch") &&
        (linkedSketchId ? w.id === linkedSketchId : w.data.strokes.length > 0),
    );
    if (drawWidget && drawWidget.data.strokes.length > 0) {
      imageBase64 =
        drawWidget.type === "ink-group"
          ? renderInkGroupToPngDataUrl(
              drawWidget.data.strokes,
              drawWidget.layout.w,
              drawWidget.layout.h,
              "light",
            )
          : renderSketchToPngDataUrl(drawWidget.data.strokes, {
              width: 960,
              height: 640,
              background: drawWidget.data.background ?? "paper",
              theme: "light",
            });
    }

    cancelPenIdleTimer();
    cancelPendingBoardSave();
    mutateBoard(
      (prev) => ({
        ...prev,
        widgets: prev.widgets.map((w) =>
          w.id === quizWidgetId && w.type === "quiz"
            ? {
                ...w,
                data: {
                  ...w.data,
                  status: "submitted",
                  questions: w.data.questions.map((q) => ({
                    ...q,
                    userAnswer: answers[q.id] ?? q.userAnswer,
                  })),
                },
              }
            : w,
        ),
      }),
      false,
    );

    await api.sendIntent(slug, nodeId, {
      intent: "chat",
      quizWidgetId,
      quizAnswers: answers,
      sketchWidgetId: drawWidget?.id,
      imageBase64,
      imageMimeType: imageBase64 ? "image/png" : undefined,
      text: "我已提交测试答案，请帮我核对并给出反馈。",
    });
    toast.success("已提交测试答案");
  };

  const handleConfirmArchive = async (payload: ArchiveConfirmRequest) => {
    const res = await api.confirmArchive(slug, nodeId, payload);
    setWorkspace((prev) => (prev ? { ...prev, node: res.node } : prev));
    setBoard((prev) => (prev ? { ...prev, pendingArchive: null } : prev));
    toast.success("已保存笔记并点亮节点");
    await loadWorkspace();
  };

  const handleDismissArchive = async () => {
    const res = await api.dismissArchive(slug, nodeId);
    setBoard(res.board);
  };

  const handleResolvePermission = async (
    requestId: string,
    decision: "allow_once" | "reject",
  ) => {
    await api.resolvePermission(requestId, { decision });
    setPermissionRequest(null);
    toast.info(decision === "allow_once" ? "已允许本次操作" : "已拒绝本次操作");
  };

  const renderMasteryControl = (widget: Widget) => {
    if (!isTeachingWidget(widget)) return null;
    const status = widget.data.masteryStatus ?? "unread";
    const isClarifying = clarifyingWidgetId === widget.id;

    const ariaLabel =
      status === "understood"
        ? `${widget.title}：已懂，点击更改`
        : status === "confused"
          ? `${widget.title}：没懂，点击重新解释或标记已懂`
          : `标记「${widget.title}」是否看懂`;

    return (
      <Dropdown>
        <Button
          isIconOnly
          size="sm"
          variant={status === "understood" ? "secondary" : "ghost"}
          aria-label={ariaLabel}
          data-mastery-trigger={widget.id}
          data-mastery-status={status}
          className={
            status === "understood"
              ? "bg-success-soft text-success-soft-foreground"
              : status === "confused"
                ? "text-warning"
                : "text-muted"
          }
        >
          {isClarifying ? (
            <Spinner size="sm" color="accent" />
          ) : status === "understood" ? (
            <CheckCircle2 className="size-4" aria-hidden="true" />
          ) : status === "confused" ? (
            <HelpCircle className="size-4" aria-hidden="true" />
          ) : (
            <Circle className="size-4" aria-hidden="true" />
          )}
        </Button>
        <Dropdown.Popover placement="bottom end" className="min-w-32">
          <Dropdown.Menu
            onAction={(key) => {
              const id = String(key);
              if (id === "understood") handleSetMastery(widget, "understood");
              else if (id === "confused") handleSetMastery(widget, "confused");
            }}
          >
            <Dropdown.Item id="understood" textValue="懂了">
              <span className="flex items-center gap-2">
                <Check className="size-4 text-success" aria-hidden="true" />
                <Label>懂了</Label>
              </span>
            </Dropdown.Item>
            <Dropdown.Item id="confused" textValue="没懂">
              <span className="flex items-center gap-2">
                <HelpCircle className="size-4 text-warning" aria-hidden="true" />
                <Label>没懂</Label>
              </span>
            </Dropdown.Item>
          </Dropdown.Menu>
        </Dropdown.Popover>
      </Dropdown>
    );
  };

  const buildWidgetOverflowItems = (widget: Widget): OverflowMenuItem[] => {
    const items: OverflowMenuItem[] = [];
    if (widget.type === "ai-chat") {
      items.push({
        id: "start-test",
        label: "开始测试",
        onAction: () => void handleStartTest(),
      });
      if (collapsedWidgets.length > 0) {
        items.push({
          id: "view-collapsed",
          label: `查看已替换旧卡（${collapsedWidgets.length}）`,
          onAction: () => setCollapsedModalOpen(true),
        });
      }
    }
    if (widget.type === "ink-group") {
      items.push({
        id: "export-png",
        label: "导出图片",
        onAction: () => {
          const png = renderInkGroupToPngDataUrl(
            widget.data.strokes,
            widget.layout.w,
            widget.layout.h,
            "light",
          );
          if (!png) return;
          const a = document.createElement("a");
          a.href = png;
          a.download = `${widget.id}.png`;
          a.click();
        },
      });
    }
    return items;
  };

  const renderWidgetBody = (widget: Widget, isInteractingBoard: boolean) => {
    switch (widget.type) {
      case "ai-chat":
        return (
          <AiChatWidget
            widget={widget}
            slug={slug}
            isStreaming={isStreaming}
            onSendMessage={handleSendMessage}
            onSendVoice={handleSendVoice}
            onCancelTurn={handleCancelTurn}
          />
        );
      case "sketch":
        return (
          <SketchWidget
            widgetId={widget.id}
            data={widget.data}
            observeEnabled={settings.autoObserveOnPenIdle}
            onChange={(nextData) => handleSketchChange(widget.id, nextData)}
            onPenIdle={handleLegacyPenIdle}
          />
        );
      case "ink-group":
        return (
          <InkGroupMobileView
            widget={widget}
            onUpdateData={(nextData) => handleUpdateInkData(widget.id, nextData)}
          />
        );
      case "knowledge-card":
        return <KnowledgeCardWidget widget={widget} slug={slug} />;
      case "interactive-web":
        return (
          <InteractiveWebWidget
            widget={widget}
            isInteractingBoard={isInteractingBoard}
            onTelemetry={handleTelemetry}
            onRequestExitFullscreen={() => setFullscreenWidgetId(null)}
          />
        );
      case "quiz":
        return (
          <QuizWidget
            widget={widget}
            slug={slug}
            onSubmitQuiz={handleSubmitQuiz}
            onStartDrawing={handleStartDrawingFromQuiz}
          />
        );
      case "note":
        return <NoteWidget widget={widget} slug={slug} />;
    }
  };

  const isCompletedNode = (workspace?.node.effectiveLevel ?? 0) >= 2;
  const observeState = aiChatWidget?.data.observeState ?? "idle";
  const observeLabel =
    settings.autoObserveOnPenIdle && observeState !== "idle"
      ? getObserveStateLabel(observeState)
      : "";

  // Consolidated top bar overflow items (shared between >=480px headerActions and <480px AppShell menu)
  const workspaceOverflowItems: AppShellOverflowItem[] = workspace
    ? [
        {
          id: "start-test",
          label: "开始测试",
          onAction: () => void handleStartTest(),
        },
        ...(isCompletedNode && workspace.node.effectiveLevel < 3
          ? [
              {
                id: "advanced",
                label: "挑战进阶",
                onAction: () => void handleQuickAction("advanced"),
              },
            ]
          : []),
        ...(isCompletedNode
          ? [
              {
                id: "review",
                label: "复习测试",
                onAction: () => void handleQuickAction("review"),
              },
            ]
          : []),
        ...(collapsedWidgets.length > 0
          ? [
              {
                id: "collapsed",
                label: `查看已替换旧卡（${collapsedWidgets.length}）`,
                onAction: () => setCollapsedModalOpen(true),
              },
            ]
          : []),
      ]
    : [];

  const headerActions =
    workspaceOverflowItems.length > 0 ? (
      <Dropdown>
        <Button isIconOnly variant="ghost" size="sm" aria-label="学习操作菜单">
          <MoreHorizontal className="size-4" aria-hidden="true" />
        </Button>
        <Dropdown.Popover placement="bottom end" className="min-w-44">
          <Dropdown.Menu
            onAction={(key) => {
              const found = workspaceOverflowItems.find((item) => item.id === String(key));
              found?.onAction();
            }}
          >
            {workspaceOverflowItems.map((item) => (
              <Dropdown.Item
                key={item.id}
                id={item.id}
                textValue={item.label}
                variant={item.variant === "danger" ? "danger" : "default"}
              >
                <Label>{item.label}</Label>
              </Dropdown.Item>
            ))}
          </Dropdown.Menu>
        </Dropdown.Popover>
      </Dropdown>
    ) : null;

  const activeMobileWidget =
    visibleWidgets.find((w) => w.id === activeMobileWidgetId) ??
    aiChatWidget ??
    visibleWidgets[0] ??
    null;

  const activeMobileIndex = activeMobileWidget
    ? Math.max(0, visibleWidgets.findIndex((w) => w.id === activeMobileWidget.id))
    : 0;

  const hasOtherUnreadMobileWidget = activeMobileWidget
    ? Array.from(mobileNewWidgetIds).some(
        (id) => id !== activeMobileWidget.id && visibleWidgets.some((w) => w.id === id),
      )
    : mobileNewWidgetIds.size > 0;

  const selectMobileWidget = (nextId: string) => {
    setActiveMobileWidgetId(nextId);
    if (mobileNewWidgetIds.has(nextId)) {
      setMobileNewWidgetIds((curr) => {
        const next = new Set(curr);
        next.delete(nextId);
        return next;
      });
    }
  };

  const activeMobileTitle = activeMobileWidget
    ? activeMobileWidget.title || getWidgetTypeLabel(activeMobileWidget.type)
    : "";

  const mobileWidgetSwitcher = activeMobileWidget ? (
    <Popover isOpen={mobileSwitcherOpen} onOpenChange={setMobileSwitcherOpen}>
      <Button
        variant="tertiary"
        size="sm"
        data-mobile-widget-switcher="true"
        aria-label={`切换学习组件，当前：${activeMobileTitle}（第 ${activeMobileIndex + 1} 项，共 ${visibleWidgets.length} 项）`}
        className="max-w-full min-w-0 justify-start gap-1 px-2"
      >
        {renderWidgetTypeIcon(activeMobileWidget.type, "size-4 shrink-0 text-muted")}
        <span className="truncate text-sm font-medium text-foreground min-w-0">
          {activeMobileTitle}
        </span>
        <span className="font-mono text-xs text-muted tabular-nums shrink-0">
          {activeMobileIndex + 1}/{visibleWidgets.length}
        </span>
        {hasOtherUnreadMobileWidget ? (
          <span
            className="size-2 rounded-full bg-accent shrink-0"
            aria-label="有新生成的组件"
          />
        ) : null}
        <ChevronDown
          className={`size-4 shrink-0 text-muted studio-motion ${
            mobileSwitcherOpen ? "rotate-180" : "rotate-0"
          }`}
          aria-hidden="true"
        />
      </Button>

      <Popover.Content
        placement="bottom start"
        offset={6}
        className="w-[min(calc(100vw-24px),22rem)] p-0"
      >
        <Popover.Dialog className="p-2 flex flex-col gap-2 outline-none">
          <div className="px-2 pt-1 flex items-center justify-between gap-2">
            <Popover.Heading className="text-xs font-medium text-muted m-0">
              学习组件
            </Popover.Heading>
            {teachingWidgets.length > 0 ? (
              <Chip
                size="sm"
                variant="soft"
                color={allUnderstood ? "success" : "default"}
              >
                <Chip.Label className="font-mono text-xs font-normal tabular-nums">
                  {understoodCount}/{teachingWidgets.length} 已理解
                </Chip.Label>
              </Chip>
            ) : null}
          </div>

          <div className="max-h-[min(60dvh,24rem)] overflow-y-auto">
            <ListBox
              aria-label="学习组件切换"
              selectionMode="single"
              selectedKeys={new Set([activeMobileWidget.id])}
              onSelectionChange={(keys) => {
                const picked = Array.from(keys)[0];
                if (picked) {
                  selectMobileWidget(String(picked));
                }
                setMobileSwitcherOpen(false);
              }}
            >
              {visibleWidgets.map((w) => {
                const title = w.title || getWidgetTypeLabel(w.type);
                const isSelected = w.id === activeMobileWidget.id;
                const isNew = mobileNewWidgetIds.has(w.id);
                const isTeaching = isTeachingWidget(w);
                const mastery = isTeaching ? (w.data.masteryStatus ?? "unread") : null;
                const isAnnotationCard =
                  w.type === "knowledge-card" && w.data.variant === "annotation";

                return (
                  <ListBox.Item
                    key={w.id}
                    id={w.id}
                    textValue={title}
                    className="data-[selected=true]:bg-accent-soft/50"
                  >
                    {renderWidgetTypeIcon(
                      w.type,
                      `size-4 shrink-0 ${isSelected ? "text-accent" : "text-muted"}`,
                    )}
                    <div className="flex-1 min-w-0">
                      <Label
                        className={`block line-clamp-2 text-sm leading-snug text-foreground ${
                          isSelected ? "font-medium" : "font-normal"
                        }`}
                      >
                        {title}
                      </Label>
                    </div>
                    {isNew ? (
                      <span
                        className="size-2 rounded-full bg-accent shrink-0"
                        aria-label="有新内容"
                      />
                    ) : null}
                    {mastery === "understood" ? (
                      <CheckCircle2
                        className="size-4 text-success shrink-0"
                        aria-label="已理解"
                      />
                    ) : mastery === "confused" ? (
                      <HelpCircle
                        className="size-4 text-warning shrink-0"
                        aria-label="未理解"
                      />
                    ) : null}
                    {isAnnotationCard ? (
                      <Chip size="sm" color="danger" variant="soft" className="shrink-0">
                        <Chip.Label>批注</Chip.Label>
                      </Chip>
                    ) : null}
                    <ListBox.ItemIndicator />
                  </ListBox.Item>
                );
              })}
            </ListBox>
          </div>

          <Separator />

          <Button
            fullWidth
            variant="ghost"
            size="sm"
            className="justify-start px-2"
            onPress={() => {
              setMobileSwitcherOpen(false);
              handleAddMobileInk();
            }}
          >
            <PenLine className="size-4 text-muted" aria-hidden="true" />
            <span>新建手绘笔记</span>
          </Button>
        </Popover.Dialog>
      </Popover.Content>
    </Popover>
  ) : null;

  return (
    <AppShell
      title={
        workspace ? `${workspace.node.code} ${workspace.node.title}` : "学习工作区"
      }
      backTo={slug ? `/roadmap/${encodeURIComponent(slug)}` : "/"}
      backLabel="返回路线图"
      headerMeta={
        workspace ? (
          <>
            <Chip
              size="sm"
              variant="soft"
              color={getNodeStateChipColor(workspace.node.derivedState)}
            >
              <Chip.Label className="text-xs font-normal">
                {getNodeStateLabel(workspace.node.derivedState)}
              </Chip.Label>
            </Chip>
            {teachingWidgets.length > 0 ? (
              <Chip
                size="sm"
                variant="soft"
                color={allUnderstood ? "success" : "default"}
              >
                <Chip.Label className="font-mono text-xs font-normal tabular-nums">
                  {understoodCount}/{teachingWidgets.length} 已理解
                </Chip.Label>
              </Chip>
            ) : null}
            {observeLabel ? (
              <Chip
                size="sm"
                variant="soft"
                color={
                  observeState === "annotated"
                    ? "warning"
                    : observeState === "watching"
                      ? "accent"
                      : "default"
                }
              >
                <Chip.Label className="text-xs font-normal">{observeLabel}</Chip.Label>
              </Chip>
            ) : null}
          </>
        ) : null
      }
      headerActions={headerActions}
      mobileOverflowItems={workspaceOverflowItems}
      fullBleed={!loading && !error}
    >
      {loading ? (
        <div
          className="flex flex-col gap-6"
          aria-busy="true"
          aria-label="正在加载学习工作区"
        >
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <Skeleton className="h-96 w-full rounded-3xl" />
            <Skeleton className="h-96 w-full rounded-3xl" />
          </div>
        </div>
      ) : error ? (
        <Alert status="danger">
          <Alert.Indicator />
          <Alert.Content className="flex flex-col gap-4">
            <Alert.Title>无法加载节点工作区</Alert.Title>
            <Alert.Description>{error}</Alert.Description>
            <div>
              <Button variant="primary" onPress={() => void loadWorkspace()}>
                <RefreshCw className="size-4" aria-hidden="true" />
                <span>重新加载</span>
              </Button>
            </div>
          </Alert.Content>
        </Alert>
      ) : board ? (
        <div className="flex-1 min-h-0 flex flex-col relative overflow-hidden">
          {isDesktop ? (
            /* >=768px: Infinite 2D Spatial Whiteboard with Background Freehand Layer + Floating Palette */
            <InfiniteBoard
              boardKey={`${board.slug}/${board.nodeId}`}
              viewport={board.viewport}
              widgets={visibleWidgets}
              focusRequest={focusRequest}
              penOnly={settings.penOnly}
              activeTool={activeTool}
              colorToken={colorToken}
              sizeTier={sizeTier}
              canUndoInk={inkUndoCount > 0}
              canRedoInk={inkRedoCount > 0}
              collapsedCount={collapsedWidgets.length}
              onToolChange={setActiveTool}
              onColorChange={setColorToken}
              onCycleSize={() =>
                setSizeTier((curr) =>
                  curr === "thin" ? "medium" : curr === "medium" ? "thick" : "thin",
                )
              }
              onUndoInk={handleUndoInk}
              onRedoInk={handleRedoInk}
              onClearAllInk={handleClearAllInk}
              onFocusHandled={handleFocusHandled}
              onViewportCommit={handleViewportCommit}
              onFocusChat={aiChatWidget ? handleFocusChat : undefined}
              onOpenCollapsed={() => setCollapsedModalOpen(true)}
              onClearSelection={() => setSelectedInkGroupId(null)}
              onBackgroundStrokeComplete={handleBackgroundStrokeComplete}
              onBackgroundErasePath={handleBackgroundErasePath}
              onLassoMerge={handleLassoMerge}
              onLassoSplit={handleLassoSplit}
            >
              {({ zoom, isBoardPanning }) => (
                <>
                  {visibleWidgets.map((widget) => {
                    if (widget.type === "ink-group") {
                      return (
                        <InkGroupFrame
                          key={widget.id}
                          widget={widget}
                          zoom={zoom}
                          isSelected={selectedInkGroupId === widget.id}
                          isFullscreen={fullscreenWidgetId === widget.id}
                          isHighlighted={highlightWidgetId === widget.id}
                          isInteractiveSelect={activeTool === "select"}
                          onSelect={() => setSelectedInkGroupId(widget.id)}
                          onToggleFullscreen={() =>
                            setFullscreenWidgetId((curr) =>
                              curr === widget.id ? null : widget.id,
                            )
                          }
                          onBringToFront={() => handleBringToFront(widget.id)}
                          onLayoutCommit={(nextLayout, scaled) =>
                            handleInkLayoutCommit(widget.id, nextLayout, scaled)
                          }
                          onUpdateData={(nextData) =>
                            handleUpdateInkData(widget.id, nextData)
                          }
                          onSplit={() => handleSplitInkGroup(widget.id)}
                          onRemove={() => handleRemoveWidget(widget.id)}
                        />
                      );
                    }

                    return (
                      <WidgetFrame
                        key={widget.id}
                        widget={widget}
                        mode="board"
                        zoom={zoom}
                        isHighlighted={highlightWidgetId === widget.id}
                        isFullscreen={fullscreenWidgetId === widget.id}
                        onToggleFullscreen={() =>
                          setFullscreenWidgetId((curr) =>
                            curr === widget.id ? null : widget.id,
                          )
                        }
                        onBringToFront={() => handleBringToFront(widget.id)}
                        onLayoutChange={(nextLayout) =>
                          handleLayoutChange(widget.id, nextLayout)
                        }
                        onInteractChange={setIsWidgetDragging}
                        onRemove={
                          widget.type === "ai-chat"
                            ? undefined
                            : () => handleRemoveWidget(widget.id)
                        }
                        overflowItems={buildWidgetOverflowItems(widget)}
                        headerExtra={renderMasteryControl(widget)}
                      >
                        {renderWidgetBody(widget, isBoardPanning || isWidgetDragging)}
                      </WidgetFrame>
                    );
                  })}
                </>
              )}
            </InfiniteBoard>
          ) : (
            /* <768px (320px–767px): Single-Bar Top Popover Widget Switcher */
            <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
              {activeMobileWidget ? (
                <WidgetFrame
                  key={activeMobileWidget.id}
                  widget={activeMobileWidget}
                  mode="mobile"
                  zoom={1}
                  isHighlighted={highlightWidgetId === activeMobileWidget.id}
                  isFullscreen={fullscreenWidgetId === activeMobileWidget.id}
                  onToggleFullscreen={() =>
                    setFullscreenWidgetId((curr) =>
                      curr === activeMobileWidget.id ? null : activeMobileWidget.id,
                    )
                  }
                  onBringToFront={() => {}}
                  onLayoutChange={() => {}}
                  onInteractChange={() => {}}
                  onRemove={
                    activeMobileWidget.type === "ai-chat"
                      ? undefined
                      : () => handleRemoveWidget(activeMobileWidget.id)
                  }
                  overflowItems={buildWidgetOverflowItems(activeMobileWidget)}
                  headerLeft={mobileWidgetSwitcher}
                  headerExtra={renderMasteryControl(activeMobileWidget)}
                >
                  {renderWidgetBody(activeMobileWidget, false)}
                </WidgetFrame>
              ) : null}
            </div>
          )}

          {/* Sleek floating 3-second auto-test countdown bar using HeroUI Toolbar */}
          {countdownSec !== null ? (
            <div
              role="status"
              aria-live="polite"
              data-auto-test-banner="true"
              className="absolute bottom-16 md:bottom-20 left-1/2 -translate-x-1/2 z-30 max-w-[calc(100%-32px)]"
            >
              <Toolbar
                isAttached
                aria-label="自动开始测试提示"
                className="px-4 py-2 ring-1 ring-success/40"
              >
                <span className="text-sm font-medium text-foreground whitespace-nowrap">
                  已全部看懂 ·{" "}
                  <span className="font-mono tabular-nums">{countdownSec}</span>{" "}
                  秒后自动开始测试
                </span>
                <Button
                  size="sm"
                  variant="primary"
                  onPress={() => void handleStartTest()}
                >
                  立即开始
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onPress={() => {
                    setAutoTestDismissedSig(teachingSignature);
                    setCountdownSec(null);
                  }}
                >
                  先等等
                </Button>
              </Toolbar>
            </div>
          ) : null}
        </div>
      ) : null}

      <ArchiveModal
        proposal={board?.pendingArchive ?? null}
        widgets={board?.widgets ?? []}
        slug={slug}
        onConfirm={handleConfirmArchive}
        onDismiss={handleDismissArchive}
      />

      <PermissionModal
        request={permissionRequest}
        onResolve={handleResolvePermission}
      />

      <CollapsedCardsModal
        isOpen={collapsedModalOpen}
        widgets={collapsedWidgets}
        slug={slug}
        onClose={() => setCollapsedModalOpen(false)}
        onRestore={handleRestoreCollapsed}
      />
    </AppShell>
  );
}
