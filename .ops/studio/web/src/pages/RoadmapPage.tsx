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
  Dropdown,
  Label,
  Skeleton,
  buttonVariants,
  toast,
} from "@heroui/react";
import { ChevronDown, GitBranch, List, Lock, RefreshCw } from "lucide-react";
import type { RoadmapGraph, RoadmapNode } from "@shared/types";
import { AppShell } from "@/components/AppShell";
import { LockedNodeModal } from "@/components/modals/LockedNodeModal";
import { api } from "@/lib/api";
import { getNodeStateChipColor, getNodeStateLabel } from "@/lib/labels";
import { useIsDesktopBoard } from "@/lib/media";

interface DagNodeData extends Record<string, unknown> {
  node: RoadmapNode;
  stageCode: string;
  onSelect: (node: RoadmapNode) => void;
}

type RoadmapFlowNode = Node<DagNodeData, "roadmapNode">;

const NODE_WIDTH = 232;
const NODE_HEIGHT = 96;

function RoadmapDagNode({ data }: NodeProps<RoadmapFlowNode>) {
  const { node, stageCode, onSelect } = data;
  const isLocked = node.derivedState === "locked";
  const isReady = node.derivedState === "ready";
  const isCompleted =
    node.derivedState === "proficient" ||
    node.derivedState === "mastered" ||
    node.derivedState === "waived";

  const borderClass = isReady
    ? "border-[var(--accent)] bg-[var(--surface)]"
    : isCompleted
      ? "border-[var(--success)]/60 bg-[var(--surface)]"
      : isLocked
        ? "border-[var(--border)] bg-[var(--surface-secondary)] opacity-75"
        : "border-[var(--warning)]/60 bg-[var(--surface)]";

  return (
    <button
      type="button"
      onClick={() => onSelect(node)}
      style={{ width: NODE_WIDTH, minHeight: NODE_HEIGHT }}
      className={`pointer-events-auto nopan text-left rounded-xl border p-4 flex flex-col justify-between gap-2 studio-motion hover:-translate-y-0.5 active:scale-[0.99] cursor-pointer ${borderClass}`}
    >
      <Handle
        type="target"
        position={Position.Left}
        className="!w-2 !h-2 !bg-[var(--border)] !border-0"
      />

      <div className="flex items-center justify-between gap-2 w-full">
        <span className="font-mono text-xs text-[var(--muted)]">
          {stageCode} · {node.code}
        </span>
        <div className="flex items-center gap-2 shrink-0">
          {isLocked ? (
            <Lock className="size-4 text-[var(--muted)]" aria-hidden="true" />
          ) : null}
          <Chip
            size="sm"
            variant="soft"
            color={getNodeStateChipColor(node.derivedState)}
          >
            <Chip.Label className="text-xs font-normal">
              {getNodeStateLabel(node.derivedState)}
            </Chip.Label>
          </Chip>
        </div>
      </div>

      <div className="text-sm font-medium text-[var(--foreground)] line-clamp-2 leading-snug">
        {node.title}
      </div>

      <Handle
        type="source"
        position={Position.Right}
        className="!w-2 !h-2 !bg-[var(--border)] !border-0"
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

export function RoadmapPage() {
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
      const res = await api.getRoadmap(slug);
      setGraph(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载路线图失败，请稍后重试。");
    } finally {
      setLoading(false);
    }
  }, [slug]);

  useEffect(() => {
    void loadGraph();
  }, [loadGraph]);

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
        ? `/learn/${encodeURIComponent(slug)}/${encodeURIComponent(node.id)}?autoStart=1`
        : `/learn/${encodeURIComponent(slug)}/${encodeURIComponent(node.id)}`;
      navigate(targetUrl);
    },
    [navigate, slug],
  );

  const handlePreviewLocked = (node: RoadmapNode) => {
    if (!slug) return;
    navigate(`/learn/${encodeURIComponent(slug)}/${encodeURIComponent(node.id)}`);
  };

  const handleWaiveNode = async (node: RoadmapNode, reason: string) => {
    if (!slug) return;
    await api.overrideNode(slug, node.id, {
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

  const selectedStage =
    graph?.stages.find((st) => st.id === selectedStageId) ?? null;

  const headerActions = graph ? (
    <div className="flex items-center gap-2">
      {effectiveView === "graph" ? (
        <Dropdown>
          <Dropdown.Trigger
            aria-label="按阶段筛选"
            className={`${buttonVariants({
              variant: "secondary",
              size: "sm",
            })} h-10 px-4 text-xs font-medium border border-[var(--border)] bg-[var(--surface-secondary)] whitespace-nowrap flex-nowrap gap-2`}
          >
            <span className="truncate max-w-32">
              {selectedStage ? `${selectedStage.code} ${selectedStage.title}` : "全部阶段"}
            </span>
            <ChevronDown className="size-4 shrink-0" aria-hidden="true" />
          </Dropdown.Trigger>
          <Dropdown.Popover placement="bottom end">
            <Dropdown.Menu
              onAction={(key) => {
                const id = String(key);
                setSelectedStageId(id === "__all__" ? null : id);
              }}
            >
              <Dropdown.Item id="__all__" textValue="全部阶段">
                <Label className="text-sm font-normal">全部阶段</Label>
              </Dropdown.Item>
              {graph.stages.map((st) => (
                <Dropdown.Item
                  key={st.id}
                  id={st.id}
                  textValue={`${st.code} ${st.title}`}
                >
                  <span className="flex items-center justify-between gap-4 w-full">
                    <Label className="text-sm font-normal">
                      {st.code} {st.title}
                    </Label>
                    <span className="font-mono text-xs text-[var(--muted)] tabular-nums">
                      {st.targetMet}/{st.total}
                    </span>
                  </span>
                </Dropdown.Item>
              ))}
            </Dropdown.Menu>
          </Dropdown.Popover>
        </Dropdown>
      ) : null}

      <div
        role="group"
        aria-label="视图切换"
        className="flex items-center rounded-lg border border-[var(--border)] bg-[var(--surface-secondary)] overflow-hidden"
      >
        <Button
          isIconOnly
          size="sm"
          variant={effectiveView === "graph" ? "primary" : "ghost"}
          aria-label="图谱视图"
          aria-pressed={effectiveView === "graph"}
          onPress={() => setViewMode("graph")}
          className="h-10 w-10 min-w-10 rounded-none"
        >
          <GitBranch className="size-4" aria-hidden="true" />
        </Button>
        <Button
          isIconOnly
          size="sm"
          variant={effectiveView === "list" ? "primary" : "ghost"}
          aria-label="列表视图"
          aria-pressed={effectiveView === "list"}
          onPress={() => setViewMode("list")}
          className="h-10 w-10 min-w-10 rounded-none"
        >
          <List className="size-4" aria-hidden="true" />
        </Button>
      </div>
    </div>
  ) : null;

  return (
    <AppShell
      title={graph?.title ?? "学习路线图"}
      backTo="/"
      backLabel="返回首页"
      headerMeta={
        graph ? (
          <span className="font-mono text-sm tabular-nums text-[var(--muted)]">
            {graph.metrics.targetMetNodes}/{graph.metrics.totalActiveNodes}
          </span>
        ) : null
      }
      headerActions={headerActions}
      fullBleed={effectiveView === "graph" && !loading && !error}
    >
      {loading ? (
        <div className="flex flex-col gap-6" aria-busy="true" aria-label="正在加载路线图">
          <div className="flex flex-wrap gap-2">
            <Skeleton className="h-10 w-24 rounded-lg" />
            <Skeleton className="h-10 w-32 rounded-lg" />
            <Skeleton className="h-10 w-32 rounded-lg" />
          </div>
          <div className="flex flex-col gap-4">
            <Skeleton className="h-16 w-full rounded-xl" />
            <Skeleton className="h-16 w-full rounded-xl" />
            <Skeleton className="h-16 w-full rounded-xl" />
          </div>
        </div>
      ) : error ? (
        <Alert status="danger" className="p-6 rounded-xl">
          <Alert.Content className="flex flex-col gap-4">
            <Alert.Title className="text-base font-medium">无法加载路线图</Alert.Title>
            <Alert.Description className="text-sm">{error}</Alert.Description>
            <div>
              <Button
                variant="primary"
                size="md"
                onPress={() => void loadGraph()}
                className="h-12 px-6 text-sm font-medium"
              >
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
              nodes={dagLayout.nodes}
              edges={dagLayout.edges}
              nodeTypes={NODE_TYPES}
              fitView
              fitViewOptions={{ padding: 0.16, maxZoom: 1 }}
              minZoom={0.35}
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
                  <div className="flex items-center justify-between gap-2 pb-2 border-b border-[var(--separator)]">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="font-mono text-xs text-[var(--muted)] shrink-0">
                        {stage.code}
                      </span>
                      <h2 className="text-base font-medium text-[var(--foreground)] m-0 truncate">
                        {stage.title}
                      </h2>
                    </div>
                    <span className="font-mono text-xs tabular-nums text-[var(--muted)] shrink-0">
                      {stage.targetMet}/{stage.total}
                    </span>
                  </div>

                  <div className="flex flex-col gap-2">
                    {stageNodes.map((node) => {
                      const isLocked = node.derivedState === "locked";
                      const isReady = node.derivedState === "ready";

                      return (
                        <button
                          key={node.id}
                          type="button"
                          onClick={() => handleNodeSelect(node)}
                          className={`w-full min-h-12 text-left rounded-xl border p-4 flex items-center justify-between gap-4 studio-motion hover:-translate-y-0.5 active:scale-[0.99] cursor-pointer ${
                            isReady
                              ? "border-[var(--accent)] bg-[var(--surface)]"
                              : isLocked
                                ? "border-[var(--border)] bg-[var(--surface-secondary)] opacity-75"
                                : "border-[var(--border)] bg-[var(--surface)]"
                          }`}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="font-mono text-xs text-[var(--muted)] shrink-0">
                              {node.code}
                            </span>
                            <span className="text-sm font-medium text-[var(--foreground)] truncate">
                              {node.title}
                            </span>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            {node.onCriticalPath && isReady ? (
                              <Chip size="sm" variant="soft" color="accent">
                                <Chip.Label className="text-xs font-normal">主线</Chip.Label>
                              </Chip>
                            ) : null}
                            {isLocked ? (
                              <Lock
                                className="size-4 text-[var(--muted)]"
                                aria-hidden="true"
                              />
                            ) : null}
                            <Chip
                              size="sm"
                              variant="soft"
                              color={getNodeStateChipColor(node.derivedState)}
                            >
                              <Chip.Label className="text-xs font-normal">
                                {getNodeStateLabel(node.derivedState)}
                              </Chip.Label>
                            </Chip>
                          </div>
                        </button>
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
