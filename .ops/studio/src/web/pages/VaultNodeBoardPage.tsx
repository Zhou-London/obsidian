import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import { useParams, useSearchParams } from "react-router-dom";
import {
  Button,
  Chip,
  Dropdown,
  Label,
  Spinner,
  Toolbar,
  toast,
} from "@heroui/react";
import { Check, CheckCircle2, Circle, HelpCircle } from "lucide-react";
import type { WsEvent } from "open-board/core";
import type {
  AiChatWidget,
  ArchiveConfirmRequest,
  ArchiveProposal,
  BoardState,
  CardWidget,
  InteractiveWebWidget,
  NodeWorkspaceResponse,
  VaultArchiveCommittedEventPayload,
  VaultArchiveProposalEventPayload,
  Widget,
  WidgetMasteryStatus,
} from "../../shared/types";
import {
  isCardWidget,
  isDrawingWidget,
  isInteractiveWebWidget,
  isNoteWidget,
  isQuizWidget,
  nextZIndex,
} from "../../shared/vault-helpers";
import type { AppShellOverflowItem, OverflowMenuItem } from "open-board/web";
import {
  BoardPage,
  useStudioSettings,
  type BoardPagePluginContext,
} from "open-board/web";
import { getVaultAssetBaseUrl, vaultApi } from "../api";
import { AgentSelector } from "../components/AgentSelector";
import { renderDrawingToPngDataUrl } from "../drawing";
import { getNodeStateChipColor, getNodeStateLabel } from "../labels";
import { ArchiveModal } from "../modals/ArchiveModal";
import { CollapsedCardsModal } from "../modals/CollapsedCardsModal";
import { NoteWidget } from "../widgets/NoteWidget";
import { QuizWidget } from "../widgets/QuizWidget";

type TeachingWidget = CardWidget | InteractiveWebWidget;

function isTeachingWidget(w: Widget): w is TeachingWidget {
  if (w.collapsed) return false;
  if (isInteractiveWebWidget(w)) return true;
  return isCardWidget(w) && w.data.variant !== "annotation";
}

function updateTeachingWidgetMastery(
  widgets: Widget[],
  widgetId: string,
  masteryStatus: WidgetMasteryStatus | undefined,
  clarifyCount?: number,
): Widget[] {
  const now = new Date().toISOString();
  return widgets.map((w): Widget => {
    if (w.id !== widgetId) return w;
    if (isCardWidget(w)) {
      return {
        ...w,
        data: {
          ...w.data,
          masteryStatus,
          ...(clarifyCount !== undefined ? { clarifyCount } : {}),
        },
        updatedAt: now,
      };
    }
    if (isInteractiveWebWidget(w)) {
      return {
        ...w,
        data: {
          ...w.data,
          masteryStatus,
          ...(clarifyCount !== undefined ? { clarifyCount } : {}),
        },
        updatedAt: now,
      };
    }
    return w;
  });
}

function asArchiveProposal(value: unknown): ArchiveProposal | null {
  if (!value || typeof value !== "object") return null;
  const obj = value as Record<string, unknown>;
  if (
    typeof obj.id === "string" &&
    typeof obj.slug === "string" &&
    typeof obj.nodeId === "string" &&
    typeof obj.noteMarkdown === "string"
  ) {
    return value as ArchiveProposal;
  }
  return null;
}

interface VaultBoardOverlayProps {
  ctx: BoardPagePluginContext;
  ctxRef: MutableRefObject<BoardPagePluginContext | null>;
  onSyncBoard: (board: BoardState) => void;
  onSyncStreaming: (isStreaming: boolean) => void;
  countdownSec: number | null;
  onStartNow: () => void;
  onDismissCountdown: () => void;
}

function VaultBoardOverlay({
  ctx,
  ctxRef,
  onSyncBoard,
  onSyncStreaming,
  countdownSec,
  onStartNow,
  onDismissCountdown,
}: VaultBoardOverlayProps) {
  ctxRef.current = ctx;

  useEffect(() => {
    onSyncBoard(ctx.board);
  }, [ctx.board, onSyncBoard]);

  useEffect(() => {
    onSyncStreaming(ctx.isStreaming);
  }, [ctx.isStreaming, onSyncStreaming]);

  if (countdownSec === null) return null;

  return (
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
        <Button size="sm" variant="primary" onPress={onStartNow}>
          立即开始
        </Button>
        <Button size="sm" variant="ghost" onPress={onDismissCountdown}>
          先等等
        </Button>
      </Toolbar>
    </div>
  );
}

export function VaultNodeBoardPage() {
  const { slug = "", nodeId = "" } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const { settings, updateSettings } = useStudioSettings();

  const boardId = slug && nodeId ? `vault:${slug}/${nodeId}` : "";
  const assetBaseUrl = slug ? getVaultAssetBaseUrl(slug) : undefined;

  const [workspace, setWorkspace] = useState<NodeWorkspaceResponse | null>(null);
  const [syncedBoard, setSyncedBoard] = useState<BoardState | null>(null);
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null);
  const [isStreaming, setIsStreaming] = useState(false);
  const [collapsedModalOpen, setCollapsedModalOpen] = useState(false);
  const [clarifyingWidgetId, setClarifyingWidgetId] = useState<string | null>(null);

  const [countdownSec, setCountdownSec] = useState<number | null>(null);
  const [autoTestDismissedSig, setAutoTestDismissedSig] = useState<string | null>(null);
  const [autoTestTriggeredSig, setAutoTestTriggeredSig] = useState<string | null>(null);

  const pluginCtxRef = useRef<BoardPagePluginContext | null>(null);
  const autoStartedRef = useRef(false);
  const commitHandledAtRef = useRef(0);

  useEffect(() => {
    autoStartedRef.current = false;
    pluginCtxRef.current = null;
    setWorkspace(null);
    setSyncedBoard(null);
    setSelectedAgentId(null);
    setIsStreaming(false);
    setCollapsedModalOpen(false);
    setClarifyingWidgetId(null);
    setCountdownSec(null);
    setAutoTestDismissedSig(null);
    setAutoTestTriggeredSig(null);
  }, [slug, nodeId]);

  const loadBoardOverride = useCallback(async (): Promise<BoardState> => {
    const res = await vaultApi.getNodeWorkspace(slug, nodeId);
    setWorkspace(res);
    setSyncedBoard(res.board);
    setSelectedAgentId((prev) => prev ?? res.board.agentId ?? null);
    const visible = res.board.widgets.filter((w) => !w.collapsed);
    const loadedTeaching = visible.filter(isTeachingWidget);
    if (
      loadedTeaching.length > 0 &&
      loadedTeaching.every((w) => w.data.masteryStatus === "understood")
    ) {
      setAutoTestDismissedSig(loadedTeaching.map((w) => w.id).sort().join(","));
    }
    return res.board;
  }, [slug, nodeId]);

  const activeAgentId =
    selectedAgentId ?? syncedBoard?.agentId ?? settings.defaultAgentId ?? undefined;

  const handleSwitchNodeAgent = useCallback(
    async (nextAgentId: string, label: string) => {
      setSelectedAgentId(nextAgentId);
      await updateSettings({ defaultAgentId: nextAgentId });
      toast.success(`已切换为 ${label}，下一条消息将使用该助手`);
    },
    [updateSettings],
  );

  useEffect(() => {
    if (!workspace || !syncedBoard || autoStartedRef.current) return;
    if (searchParams.get("autoStart") !== "1") return;
    autoStartedRef.current = true;
    setSearchParams({}, { replace: true });

    const chatWidget = syncedBoard.widgets.find(
      (w): w is AiChatWidget => w.type === "ai-chat",
    );
    const hasMessages = (chatWidget?.data.messages.length ?? 0) > 0;
    if (!hasMessages && slug && nodeId) {
      void vaultApi
        .sendNodeIntent(slug, nodeId, { intent: "enter_node", agentId: activeAgentId })
        .catch((err) => {
          toast.danger(
            err instanceof Error ? err.message : "启动教练开讲失败，可直接输入问题开始。",
          );
        });
    }
  }, [workspace, syncedBoard, searchParams, setSearchParams, slug, nodeId, activeAgentId]);

  const visibleWidgets = useMemo(
    () => (syncedBoard?.widgets ?? []).filter((w) => !w.collapsed),
    [syncedBoard?.widgets],
  );

  const collapsedWidgets = useMemo(
    () => (syncedBoard?.widgets ?? []).filter((w) => Boolean(w.collapsed)),
    [syncedBoard?.widgets],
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

  const hasPendingArchive = Boolean(asArchiveProposal(syncedBoard?.pendingArchive));

  const handleStartTest = useCallback(async () => {
    const ctx = pluginCtxRef.current;
    if (!slug || !nodeId || ctx?.isStreaming) return;
    setCountdownSec(null);
    setAutoTestTriggeredSig(teachingSignature);
    const targetLevel: 2 | 3 = workspace && workspace.node.effectiveLevel >= 2 ? 3 : 2;
    try {
      await ctx?.flushPendingBoardSave();
      await vaultApi.sendNodeIntent(slug, nodeId, {
        intent: "start_test",
        targetLevel,
        agentId: activeAgentId,
      });
    } catch (err) {
      toast.danger(err instanceof Error ? err.message : "开始测试失败，请稍后重试。");
    }
  }, [slug, nodeId, teachingSignature, workspace, activeAgentId]);

  useEffect(() => {
    const shouldCountdown =
      allUnderstood &&
      !hasActiveQuiz &&
      !isStreaming &&
      !hasPendingArchive &&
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
    hasPendingArchive,
    autoTestDismissedSig,
    autoTestTriggeredSig,
    teachingSignature,
    handleStartTest,
  ]);

  const handleQuickAction = useCallback(
    async (kind: "advanced" | "review") => {
      const ctx = pluginCtxRef.current;
      if (!slug || !nodeId || ctx?.isStreaming) return;
      try {
        await ctx?.flushPendingBoardSave();
        if (kind === "advanced") {
          await vaultApi.sendNodeIntent(slug, nodeId, {
            intent: "challenge_advanced",
            targetLevel: 3,
            agentId: activeAgentId,
          });
        } else {
          await vaultApi.sendNodeIntent(slug, nodeId, {
            intent: "start_test",
            targetLevel: workspace?.node.effectiveLevel === 3 ? 3 : 2,
            agentId: activeAgentId,
          });
        }
      } catch (err) {
        toast.danger(err instanceof Error ? err.message : "发起请求失败，请稍后重试。");
      }
    },
    [slug, nodeId, workspace?.node.effectiveLevel, activeAgentId],
  );

  const handleSetMastery = useCallback(
    (widget: TeachingWidget, nextStatus: WidgetMasteryStatus) => {
      const ctx = pluginCtxRef.current;
      if (!ctx || !slug || !nodeId) return;

      if (nextStatus === "understood") {
        setAutoTestDismissedSig(null);
        ctx.mutateBoard((prev) => ({
          ...prev,
          widgets: updateTeachingWidgetMastery(prev.widgets, widget.id, "understood"),
        }));
        return;
      }

      if (nextStatus === "confused") {
        if (ctx.isStreaming) {
          toast.info("教练正在回复中，请稍候片刻再点。");
          return;
        }
        const prevStatus = widget.data.masteryStatus;
        const prevClarifyCount = widget.data.clarifyCount;
        const attempt = (prevClarifyCount ?? 0) + 1;
        setClarifyingWidgetId(widget.id);

        const applyClarifyState = (
          status: WidgetMasteryStatus | undefined,
          clarifyCount: number | undefined,
        ) => {
          ctx.mutateBoard(
            (prev) => ({
              ...prev,
              widgets: updateTeachingWidgetMastery(
                prev.widgets,
                widget.id,
                status,
                clarifyCount,
              ),
            }),
            false,
          );
        };

        void (async () => {
          try {
            await ctx.flushPendingBoardSave();
            applyClarifyState("confused", attempt);
            await vaultApi.sendNodeIntent(slug, nodeId, {
              intent: "clarify_widget",
              widgetId: widget.id,
              clarifyAttempt: attempt,
              agentId: activeAgentId,
            });
          } catch (err) {
            setClarifyingWidgetId(null);
            applyClarifyState(prevStatus, prevClarifyCount);
            toast.danger(
              err instanceof Error ? err.message : "请求重新讲解失败，请稍后重试。",
            );
          }
        })();
      }
    },
    [slug, nodeId, activeAgentId],
  );

  const handleSubmitQuiz = useCallback(
    async (
      quizWidgetId: string,
      answers: Record<string, string>,
      linkedSketchId?: string,
    ) => {
      const ctx = pluginCtxRef.current;
      if (!slug || !nodeId) return;

      let imageBase64: string | undefined;
      const drawWidget = ctx?.board.widgets.find(
        (w) =>
          !w.collapsed &&
          isDrawingWidget(w) &&
          (linkedSketchId ? w.id === linkedSketchId : w.data.strokes.length > 0),
      );
      if (drawWidget && isDrawingWidget(drawWidget) && drawWidget.data.strokes.length > 0) {
        imageBase64 = renderDrawingToPngDataUrl(drawWidget);
      }

      await ctx?.flushPendingBoardSave();
      ctx?.mutateBoard(
        (prev) => ({
          ...prev,
          widgets: prev.widgets.map((w): Widget =>
            w.id === quizWidgetId && isQuizWidget(w)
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

      await vaultApi.sendNodeIntent(slug, nodeId, {
        intent: "chat",
        quizWidgetId,
        quizAnswers: answers,
        sketchWidgetId: drawWidget?.id,
        imageBase64,
        imageMimeType: imageBase64 ? "image/png" : undefined,
        text: "我已提交测试答案，请帮我核对并给出反馈。",
        agentId: activeAgentId,
      });
      toast.success("已提交测试答案");
    },
    [slug, nodeId, activeAgentId],
  );

  const handleSendChatIntent = useCallback(
    async (params: { text?: string; audioBase64?: string; audioMimeType?: string }) => {
      if (!slug || !nodeId) return;
      await vaultApi.sendNodeIntent(slug, nodeId, {
        intent: "chat",
        text: params.text,
        audioBase64: params.audioBase64,
        audioMimeType: params.audioMimeType,
        agentId: activeAgentId,
      });
    },
    [slug, nodeId, activeAgentId],
  );

  const handleSendPenIdleIntent = useCallback(
    async (params: {
      sketchWidgetId: string;
      sketchRevision: number;
      imageBase64: string;
      imageMimeType: string;
    }) => {
      if (!slug || !nodeId) return;
      await vaultApi.sendNodeIntent(slug, nodeId, {
        intent: "pen_idle_observe",
        sketchWidgetId: params.sketchWidgetId,
        sketchRevision: params.sketchRevision,
        imageBase64: params.imageBase64,
        imageMimeType: params.imageMimeType,
        agentId: activeAgentId,
      });
    },
    [slug, nodeId, activeAgentId],
  );

  const handleCustomWsEvent = useCallback(
    (
      event: WsEvent,
      ctx: {
        setBoard: Dispatch<SetStateAction<BoardState | null>>;
        refreshBoard: () => Promise<void>;
      },
    ) => {
      if (event.type === "ai_turn_end" && event.roomKey === boardId && !event.silent) {
        setClarifyingWidgetId(null);
        return;
      }

      if (
        event.type === "plugin_event" &&
        event.pluginId === "vault-study" &&
        event.roomKey === boardId
      ) {
        if (event.eventType === "archive_proposal") {
          const payload = event.payload as VaultArchiveProposalEventPayload | undefined;
          if (payload?.proposal) {
            ctx.setBoard((prev) =>
              prev ? { ...prev, pendingArchive: payload.proposal } : prev,
            );
          }
          return;
        }

        if (event.eventType === "archive_committed") {
          const payload = event.payload as VaultArchiveCommittedEventPayload | undefined;
          if (payload?.node) {
            setWorkspace((prev) => (prev ? { ...prev, node: payload.node } : prev));
          }
          ctx.setBoard((prev) => (prev ? { ...prev, pendingArchive: null } : prev));
          if (Date.now() - commitHandledAtRef.current > 2000) {
            toast.success("已归档笔记并点亮节点");
            void ctx.refreshBoard();
          }
        }
      }
    },
    [boardId],
  );

  const renderWidgetHeaderExtra = (widget: Widget) => {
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

  const renderMobileWidgetBadge = (w: Widget) => {
    const isTeaching = isTeachingWidget(w);
    const mastery = isTeaching ? (w.data.masteryStatus ?? "unread") : null;
    const isAnnotationCard = isCardWidget(w) && w.data.variant === "annotation";

    if (mastery === "understood") {
      return (
        <CheckCircle2 className="size-4 text-success shrink-0" aria-label="已理解" />
      );
    }
    if (mastery === "confused") {
      return <HelpCircle className="size-4 text-warning shrink-0" aria-label="未理解" />;
    }
    if (isAnnotationCard) {
      return (
        <Chip size="sm" color="danger" variant="soft" className="shrink-0">
          <Chip.Label>批注</Chip.Label>
        </Chip>
      );
    }
    return null;
  };

  const getWidgetOverflowItems = (widget: Widget): OverflowMenuItem[] => {
    if (widget.type !== "ai-chat") return [];
    const items: OverflowMenuItem[] = [
      {
        id: "start-test",
        label: "开始测试",
        onAction: () => void handleStartTest(),
      },
    ];
    if (collapsedWidgets.length > 0) {
      items.push({
        id: "view-collapsed",
        label: `查看已替换旧卡（${collapsedWidgets.length}）`,
        onAction: () => setCollapsedModalOpen(true),
      });
    }
    return items;
  };

  const renderCustomWidget = (
    widget: Widget,
    ctx: { isInteractingBoard: boolean; onStartDrawing: () => void },
  ) => {
    if (isQuizWidget(widget)) {
      return (
        <QuizWidget
          widget={widget}
          slug={slug}
          assetBaseUrl={assetBaseUrl}
          onSubmitQuiz={handleSubmitQuiz}
          onStartDrawing={() => ctx.onStartDrawing()}
        />
      );
    }
    if (isNoteWidget(widget)) {
      return <NoteWidget widget={widget} slug={slug} assetBaseUrl={assetBaseUrl} />;
    }
    return null;
  };

  const isCompletedNode = (workspace?.node.effectiveLevel ?? 0) >= 2;

  const extraOverflowItems: AppShellOverflowItem[] = workspace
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

  const headerMeta = workspace ? (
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
        <Chip size="sm" variant="soft" color={allUnderstood ? "success" : "default"}>
          <Chip.Label className="font-mono text-xs font-normal tabular-nums">
            {understoodCount}/{teachingWidgets.length} 已理解
          </Chip.Label>
        </Chip>
      ) : null}
      <AgentSelector
        compact
        value={activeAgentId ?? null}
        isDisabled={isStreaming}
        onChange={handleSwitchNodeAgent}
      />
    </>
  ) : undefined;

  const mobilePopoverHeaderSummary =
    teachingWidgets.length > 0 ? (
      <Chip size="sm" variant="soft" color={allUnderstood ? "success" : "default"}>
        <Chip.Label className="font-mono text-xs font-normal tabular-nums">
          {understoodCount}/{teachingWidgets.length} 已理解
        </Chip.Label>
      </Chip>
    ) : undefined;

  return (
    <BoardPage
      boardIdOverride={boardId}
      titleOverride={
        workspace ? `${workspace.node.code} ${workspace.node.title}` : "学习工作区"
      }
      backTo={slug ? `/roadmap/${encodeURIComponent(slug)}` : "/"}
      backLabel="返回路线图"
      slug={slug}
      assetBaseUrl={assetBaseUrl}
      loadBoardOverride={loadBoardOverride}
      headerMeta={headerMeta}
      extraOverflowItems={extraOverflowItems}
      renderCustomWidget={renderCustomWidget}
      renderWidgetHeaderExtra={renderWidgetHeaderExtra}
      getWidgetOverflowItems={getWidgetOverflowItems}
      renderMobileWidgetBadge={renderMobileWidgetBadge}
      mobilePopoverHeaderSummary={mobilePopoverHeaderSummary}
      onSendChatIntent={handleSendChatIntent}
      onSendPenIdleIntent={handleSendPenIdleIntent}
      onCustomWsEvent={handleCustomWsEvent}
      renderBoardOverlay={(ctx) => (
        <VaultBoardOverlay
          ctx={ctx}
          ctxRef={pluginCtxRef}
          onSyncBoard={setSyncedBoard}
          onSyncStreaming={setIsStreaming}
          countdownSec={countdownSec}
          onStartNow={() => void handleStartTest()}
          onDismissCountdown={() => {
            setAutoTestDismissedSig(teachingSignature);
            setCountdownSec(null);
          }}
        />
      )}
      renderExtraModals={(ctx) => (
        <>
          <ArchiveModal
            proposal={asArchiveProposal(ctx.board.pendingArchive)}
            widgets={ctx.board.widgets}
            slug={slug}
            assetBaseUrl={assetBaseUrl}
            existingNoteMarkdown={workspace?.noteMarkdown ?? null}
            onConfirm={async (payload: ArchiveConfirmRequest) => {
              const res = await vaultApi.confirmArchive(slug, nodeId, payload);
              commitHandledAtRef.current = Date.now();
              setWorkspace((prev) => (prev ? { ...prev, node: res.node } : prev));
              ctx.setBoard((prev) => (prev ? { ...prev, pendingArchive: null } : prev));
              toast.success("已保存笔记并点亮节点");
              await ctx.refreshBoard();
            }}
            onDismiss={async () => {
              const res = await vaultApi.dismissArchive(slug, nodeId);
              ctx.setBoard(res.board);
            }}
          />

          <CollapsedCardsModal
            isOpen={collapsedModalOpen}
            widgets={ctx.board.widgets.filter((w) => Boolean(w.collapsed))}
            slug={slug}
            assetBaseUrl={assetBaseUrl}
            onClose={() => setCollapsedModalOpen(false)}
            onRestore={(widgetId) => {
              ctx.mutateBoard((prev) => ({
                ...prev,
                widgets: prev.widgets.map((w) =>
                  w.id === widgetId
                    ? {
                        ...w,
                        collapsed: false,
                        layout: { ...w.layout, z: nextZIndex(prev.widgets) },
                      }
                    : w,
                ),
              }));
              setCollapsedModalOpen(false);
              ctx.requestFocus(widgetId);
            }}
          />
        </>
      )}
    />
  );
}
