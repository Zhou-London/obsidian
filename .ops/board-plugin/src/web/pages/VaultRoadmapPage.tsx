import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import dagre from "@dagrejs/dagre";
import {
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import {
  Alert,
  Button,
  Chip,
  ListBox,
  Select,
  Separator,
  Skeleton,
  Surface,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  toast,
} from "@heroui/react";
import { GitBranch, List, Lock, RefreshCw } from "lucide-react";
import type { WsEvent } from "@open-board/core";
import type {
  RoadmapGraph,
  RoadmapNode,
  VaultRoadmapUpdatedEventPayload,
} from "@vault-study/shared/types";
import { AppShell } from "@/components/AppShell";
import { useIsDesktopBoard } from "@/lib/media";
import { useStudioSocket } from "@/lib/ws";
import { vaultApi } from "../api";
import { getNodeStateChipColor, getNodeStateLabel } from "../labels";
import { LockedNodeModal } from "../modals/LockedNodeModal";

interface DagNodeData extends Record<string, unknown> {
  node: RoadmapNode;
  stageCode: string;
  onSelect: (node: RoadmapNode) => void;
}

type RoadmapFlowNode = Node<DagNodeData, "roadmapNode">;

const NODE_WIDTH = 240;
const NODE_HEIGHT = 96;

function RoadmapDagNode({ data }: NodeProps<RoadmapFlowNode>) {
  const { node, stageCode, onSelect } = data;
  const isLocked = node.derivedState === "locked";
  const isReady = node.derivedState === "ready";
  const isCompleted =
    node.derivedState === "proficient" ||
    node.derivedState === "mastered" ||
    node.derivedState === "waived";

  const surfaceStateClass = isReady
    ? "bg-surface shadow-surface ring-2 ring-accent"
    : isCompleted
      ? "bg-surface shadow-surface ring-1 ring-success/40"
      : isLocked
        ? "bg-surface-secondary opacity-70"
        : "bg-surface shadow-surface ring-1 ring-warning/40";

  return (
    <button
      type="button"
      onClick={() => onSelect(node)}
      style={{ width: NODE_WIDTH, minHeight: NODE_HEIGHT }}
      className={`pointer-events-auto nopan text-left rounded-2xl border-0 p-4 flex flex-col justify-between gap-2 studio-motion hover:-translate-y-0.5 active:opacity-90 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus ${surfaceStateClass}`}
    >
      <Handle
        type="target"
        position={Position.Left}
        className="!w-2 !h-2 !bg-border !border-0"
      />

      <div className="flex items-center justify-between gap-2 w-full">
        <span className="font-mono text-xs text-muted truncate min-w-0">
          {stageCode} · {node.code}
        </span>
        <div className="flex items-center gap-2 shrink-0">
          {isLocked ? (
            <Lock className="size-4 text-muted" aria-hidden="true" />
          ) : null}
          <Chip
            size="sm"
            variant="soft"
            color={getNodeStateChipColor(node.derivedState)}
          >
            <Chip.Label>{getNodeStateLabel(node.derivedState)}</Chip.Label>
          </Chip>
        </div>
      </div>

      <div className="text-sm font-medium text-foreground line-clamp-2 leading-snug break-words">
        {node.title}
      </div>

      <Handle
        type="source"
        position={Position.Right}
        className="!w-2 !h-2 !bg-border !border-0"
      />
    </button>
  );
}

const NODE_TYPES = { roadmapNode: RoadmapDagNode };

function buildDagLayout(
  graph: RoadmapGraph,
  onSelect: (node: RoadmapNode) => void,
): { nodes: RoadmapFlowNode[]; edges: Edge[] } {
  const g = new dagre.graphlib.Graph();
  g.setDefaultEdgeLabel(() => ({}));
  g.setGraph({
    rankdir: "LR",
    nodesep: 32,
    ranksep: 88,
    marginx: 32,
    marginy: 32,
  });

  const stageMap = new Map(graph.stages.map((s) => [s.id, s.code]));
  const criticalSet = new Set(graph.criticalPathIds);

  for (const n of graph.nodes) {
    g.setNode(n.id, { width: NODE_WIDTH, height: NODE_HEIGHT });
  }
  for (const e of graph.edges) {
    g.setEdge(e.from, e.to);
  }
  dagre.layout(g);

  const nodes: RoadmapFlowNode[] = graph.nodes.map((n) => {
    const pos = g.node(n.id);
    return {
      id: n.id,
      type: "roadmapNode",
      position: {
        x: Math.round((pos?.x ?? 0) - NODE_WIDTH / 2),
        y: Math.round((pos?.y ?? 0) - NODE_HEIGHT / 2),
      },
      data: {
        node: n,
        stageCode: stageMap.get(n.stage) ?? "",
        onSelect,
      },
      style: { pointerEvents: "all" },
      width: NODE_WIDTH,
      height: NODE_HEIGHT,
      initialWidth: NODE_WIDTH,
      initialHeight: NODE_HEIGHT,
      draggable: false,
      selectable: true,
    };
  });

  const edges: Edge[] = graph.edges.map((e) => {
    const isCritical = criticalSet.has(e.from) && criticalSet.has(e.to) && e.type === "hard";
    const isSoft = e.type === "soft";
    return {
      id: e.id,
      source: e.from,
      target: e.to,
      type: "smoothstep",
      animated: false,
      style: {
        stroke: isCritical ? "var(--accent)" : "var(--border)",
        strokeWidth: isCritical ? 2 : 1.5,
        strokeDasharray: isSoft ? "6 4" : undefined,
      },
      markerEnd: {
        type: MarkerType.ArrowClosed,
        color: isCritical ? "var(--accent)" : "var(--muted)",
        width: 16,
        height: 16,
      },
    };
  });

  return { nodes, edges };
}

export function VaultRoadmapPage() {
  const { slug = "" } = useParams();
  const navigate = useNavigate();
  const isDesktop = useIsDesktopBoard();

  const [graph, setGraph] = useState<RoadmapGraph | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<"graph" | "list" | null>(null);
  const [selectedStageId, setSelectedStageId] = useState<string | null>(null);
  const [lockedModalNode, setLockedModalNode] = useState<RoadmapNode | null>(null);

  const effectiveView: "graph" | "list" = viewMode ?? (isDesktop ? "graph" : "list");

  const loadGraph = useCallback(async () => {
    if (!slug) return;
    setLoading(true);
    setError(null);
    try {
      const res = await vaultApi.getRoadmap(slug);
      setGraph(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载路线图失败，请稍后重试。");
    } finally {
      setLoading(false);
    }
  }, [slug]);

  useEffect(() => {
    setSelectedStageId(null);
    void loadGraph();
  }, [loadGraph]);

  const handleGlobalWsEvent = useCallback(
    (event: WsEvent) => {
      if (
        event.type === "plugin_event" &&
        event.pluginId === "vault-study" &&
        event.eventType === "roadmap_updated"
      ) {
        const payload = event.payload as VaultRoadmapUpdatedEventPayload | undefined;
        if (!payload?.slug || payload.slug === slug) {
          void loadGraph();
        }
      }
    },
    [slug, loadGraph],
  );

  useStudioSocket(slug ? "global" : null, handleGlobalWsEvent);

  const handleNodeSelect = useCallback(
    (node: RoadmapNode) => {
      if (!slug) return;
      if (node.derivedState === "locked") {
        setLockedModalNode(node);
        return;
      }
      const isFirstReadyVisit =
        node.derivedState === "ready" && !node.hasStudioBoard && !node.hasSession;
      const targetUrl = isFirstReadyVisit
        ? `/vault/learn/${encodeURIComponent(slug)}/${encodeURIComponent(node.id)}?autoStart=1`
        : `/vault/learn/${encodeURIComponent(slug)}/${encodeURIComponent(node.id)}`;
      navigate(targetUrl);
    },
    [navigate, slug],
  );

  const handlePreviewLocked = (node: RoadmapNode) => {
    if (!slug) return;
    navigate(`/vault/learn/${encodeURIComponent(slug)}/${encodeURIComponent(node.id)}`);
  };

  const handleWaiveNode = async (node: RoadmapNode, reason: string) => {
    if (!slug) return;
    await vaultApi.overrideNode(slug, node.id, {
      state: "waived",
      waivedLevel: 2,
      reason,
    });
    toast.success(`已为「${node.title}」跳过基础`);
    await loadGraph();
  };

  const dagLayout = useMemo(() => {
    if (!graph) return { nodes: [], edges: [] };
    if (!selectedStageId) return buildDagLayout(graph, handleNodeSelect);
    const stageNodes = graph.nodes.filter((n) => n.stage === selectedStageId);
    const nodeIds = new Set(stageNodes.map((n) => n.id));
    const stageEdges = graph.edges.filter(
      (e) => nodeIds.has(e.from) && nodeIds.has(e.to),
    );
    return buildDagLayout(
      { ...graph, nodes: stageNodes, edges: stageEdges },
      handleNodeSelect,
    );
  }, [graph, selectedStageId, handleNodeSelect]);

  const headerActions = graph ? (
    <div className="flex items-center gap-2">
      {effectiveView === "graph" ? (
        <Select
          aria-label="按阶段筛选"
          variant="secondary"
          value={selectedStageId ?? "__all__"}
          onChange={(val) => {
            const id = val ? String(val) : "__all__";
            setSelectedStageId(id === "__all__" ? null : id);
          }}
          className="w-28 xs:w-44 md:w-52"
        >
          <Select.Trigger>
            <Select.Value className="truncate" />
            <Select.Indicator />
          </Select.Trigger>
          <Select.Popover placement="bottom end" className="min-w-60">
            <ListBox>
              <ListBox.Item id="__all__" textValue="全部阶段">
                全部阶段
                <ListBox.ItemIndicator />
              </ListBox.Item>
              {graph.stages.map((st) => (
                <ListBox.Item
                  key={st.id}
                  id={st.id}
                  textValue={`${st.code} ${st.title}`}
                >
                  <div className="flex items-center justify-between gap-2 w-full">
                    <span className="truncate">
                      {st.code} {st.title}
                    </span>
                    <span className="font-mono text-xs text-muted tabular-nums shrink-0">
                      {st.targetMet}/{st.total}
                    </span>
                  </div>
                  <ListBox.ItemIndicator />
                </ListBox.Item>
              ))}
            </ListBox>
          </Select.Popover>
        </Select>
      ) : null}

      <ToggleButtonGroup
        size="sm"
        selectionMode="single"
        disallowEmptySelection
        aria-label="视图切换"
        selectedKeys={new Set([effectiveView])}
        onSelectionChange={(keys) => {
          const picked = Array.from(keys)[0];
          if (picked === "graph" || picked === "list") {
            setViewMode(picked);
          }
        }}
      >
        <Tooltip delay={400}>
          <ToggleButton isIconOnly id="graph" aria-label="图谱视图">
            <GitBranch className="size-4" aria-hidden="true" />
          </ToggleButton>
          <Tooltip.Content>
            <p>图谱视图</p>
          </Tooltip.Content>
        </Tooltip>
        <Tooltip delay={400}>
          <ToggleButton isIconOnly id="list" aria-label="列表视图">
            <ToggleButtonGroup.Separator />
            <List className="size-4" aria-hidden="true" />
          </ToggleButton>
          <Tooltip.Content>
            <p>列表视图</p>
          </Tooltip.Content>
        </Tooltip>
      </ToggleButtonGroup>
    </div>
  ) : null;

  return (
    <AppShell
      title={graph?.title ?? "学习路线图"}
      backTo="/vault"
      backLabel="返回 Vault 首页"
      headerMeta={
        graph ? (
          <Chip size="sm" variant="soft" color="default">
            <Chip.Label className="font-mono tabular-nums">
              {graph.metrics.targetMetNodes}/{graph.metrics.totalActiveNodes}
            </Chip.Label>
          </Chip>
        ) : null
      }
      headerActions={headerActions}
      fullBleed={effectiveView === "graph" && !loading && !error}
    >
      {loading ? (
        <div className="flex flex-col gap-6" aria-busy="true" aria-label="正在加载路线图">
          <div className="flex flex-wrap gap-2">
            <Skeleton className="h-10 w-24 rounded-2xl" />
            <Skeleton className="h-10 w-32 rounded-2xl" />
            <Skeleton className="h-10 w-32 rounded-2xl" />
          </div>
          <div className="flex flex-col gap-4">
            <Skeleton className="h-16 w-full rounded-3xl" />
            <Skeleton className="h-16 w-full rounded-3xl" />
            <Skeleton className="h-16 w-full rounded-3xl" />
          </div>
        </div>
      ) : error ? (
        <Alert status="danger">
          <Alert.Indicator />
          <Alert.Content className="flex flex-col gap-4">
            <Alert.Title>无法加载路线图</Alert.Title>
            <Alert.Description>{error}</Alert.Description>
            <div>
              <Button variant="primary" onPress={() => void loadGraph()}>
                <RefreshCw className="size-4" aria-hidden="true" />
                <span>重新加载</span>
              </Button>
            </div>
          </Alert.Content>
        </Alert>
      ) : graph ? (
        effectiveView === "graph" ? (
          <div className="flex-1 min-h-0 w-full">
            <ReactFlow
              key={selectedStageId ?? "__all__"}
              nodes={dagLayout.nodes}
              edges={dagLayout.edges}
              nodeTypes={NODE_TYPES}
              fitView
              fitViewOptions={{ padding: "6%", minZoom: 0.15, maxZoom: 1 }}
              minZoom={0.15}
              maxZoom={1.5}
              nodesDraggable={false}
              nodesConnectable={false}
              elementsSelectable={true}
              proOptions={{ hideAttribution: true }}
            >
              <Background
                variant={BackgroundVariant.Dots}
                gap={24}
                size={1}
                color="var(--board-dot)"
              />
              <Controls showInteractive={false} />
            </ReactFlow>
          </div>
        ) : (
          <div className="flex flex-col gap-8">
            {graph.stages.map((stage) => {
              const stageNodes = graph.nodes.filter((n) => n.stage === stage.id);
              return (
                <section
                  key={stage.id}
                  aria-label={`${stage.code} ${stage.title}`}
                  className="flex flex-col gap-4"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <Chip size="sm" variant="soft" color="default" className="shrink-0">
                        <Chip.Label className="font-mono">{stage.code}</Chip.Label>
                      </Chip>
                      <h2 className="text-base font-semibold text-foreground m-0 truncate">
                        {stage.title}
                      </h2>
                    </div>
                    <span className="font-mono text-xs tabular-nums text-muted shrink-0">
                      {stage.targetMet}/{stage.total}
                    </span>
                  </div>

                  <Separator />

                  <div className="flex flex-col gap-2">
                    {stageNodes.map((node) => {
                      const isLocked = node.derivedState === "locked";
                      const isReady = node.derivedState === "ready";

                      return (
                        <Surface
                          key={node.id}
                          variant={isLocked ? "secondary" : "default"}
                          className={`rounded-2xl studio-motion ${
                            isReady
                              ? "shadow-surface ring-1 ring-accent"
                              : isLocked
                                ? "opacity-75"
                                : "shadow-surface"
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => handleNodeSelect(node)}
                            className="w-full min-h-12 text-left rounded-2xl border-0 bg-transparent p-4 flex items-center justify-between gap-4 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="font-mono text-xs text-muted shrink-0">
                                {node.code}
                              </span>
                              <span className="text-sm font-medium text-foreground truncate">
                                {node.title}
                              </span>
                            </div>

                            <div className="flex items-center gap-2 shrink-0">
                              {node.onCriticalPath && isReady ? (
                                <Chip size="sm" variant="soft" color="accent">
                                  <Chip.Label>主线</Chip.Label>
                                </Chip>
                              ) : null}
                              {isLocked ? (
                                <Lock
                                  className="size-4 text-muted"
                                  aria-hidden="true"
                                />
                              ) : null}
                              <Chip
                                size="sm"
                                variant="soft"
                                color={getNodeStateChipColor(node.derivedState)}
                              >
                                <Chip.Label>
                                  {getNodeStateLabel(node.derivedState)}
                                </Chip.Label>
                              </Chip>
                            </div>
                          </button>
                        </Surface>
                      );
                    })}
                  </div>
                </section>
              );
            })}
          </div>
        )
      ) : null}

      <LockedNodeModal
        node={lockedModalNode}
        onClose={() => setLockedModalNode(null)}
        onPreview={handlePreviewLocked}
        onWaive={handleWaiveNode}
      />
    </AppShell>
  );
}
