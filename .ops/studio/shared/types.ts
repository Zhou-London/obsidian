/**
 * Shared TypeScript contracts for Vault Study Studio V1 (Server + Web).
 * Zero runtime exports so both Node ESM and Vite/React can `import type` cleanly.
 */

export type MasteryLevel = 0 | 1 | 2 | 3;

export type NodeDerivedState =
  | 'locked'
  | 'ready'
  | 'familiar'
  | 'proficient'
  | 'mastered'
  | 'waived'
  | 'pruned';

export type ReviewQuality = 'solid' | 'shaky' | 'forgotten';

export type OverrideState = 'waived' | 'pruned' | 'none';

export type ThemePreference = 'system' | 'light' | 'dark';

export type FontSizePreference = 'sm' | 'md' | 'lg' | 'xl';

export type FontFamilyPreference = 'noto-sans' | 'system' | 'wenkai';

export interface StudioSettings {
  autoObserveOnPenIdle: boolean;
  penIdleDelayMs: number;
  penOnly: boolean;
  theme: ThemePreference;
  fontSize: FontSizePreference;
  fontFamily: FontFamilyPreference;
}

export type WidgetMasteryStatus = 'unread' | 'understood' | 'confused';

export type WidgetType =
  | 'ai-chat'
  | 'sketch'
  | 'ink-group'
  | 'knowledge-card'
  | 'interactive-web'
  | 'quiz'
  | 'note';

export type IntentType =
  | 'enter_node'
  | 'chat'
  | 'start_test'
  | 'generate_widget'
  | 'pen_idle_observe'
  | 'challenge_advanced'
  | 'review_item'
  | 'clarify_widget';

export type ObserveState = 'idle' | 'watching' | 'seen' | 'annotated';

// ---------------------------------------------------------------------------
// Widgets & Whiteboard
// ---------------------------------------------------------------------------

export interface WidgetLayout {
  x: number;
  y: number;
  w: number;
  h: number;
  z: number;
  minimized?: boolean;
}

export interface ChatAttachment {
  kind: 'image' | 'audio';
  mimeType: string;
  label?: string;
  dataUrl?: string;
}

export interface ToolEventSummary {
  id: string;
  name: string;
  status: 'running' | 'completed' | 'failed';
  label: string;
  updatedAt: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  text: string;
  createdAt: string;
  intent?: IntentType;
  streaming?: boolean;
  attachments?: ChatAttachment[];
  toolEvents?: ToolEventSummary[];
}

export interface AiChatWidgetData {
  messages: ChatMessage[];
  observeEnabled: boolean;
  observeState: ObserveState;
  activeTurnId?: string | null;
}

export type SketchTool = 'pen' | 'highlighter' | 'eraser';

export interface SketchStroke {
  id: string;
  tool: SketchTool;
  color: string;
  size: number;
  /** Array of [x, y, pressure] tuples */
  points: [number, number, number][];
}

export interface SketchWidgetData {
  strokes: SketchStroke[];
  revision: number;
  background?: 'paper' | 'grid' | 'blank';
  lastObservedRevision?: number;
  lastExportedPath?: string;
}

export interface InkGroupWidgetData {
  /** Strokes stored in local coordinates relative to layout.x / layout.y */
  strokes: SketchStroke[];
  revision: number;
  label?: string;
  lastObservedRevision?: number;
  lastExportedPath?: string;
}

export type KnowledgeCardVariant = 'concept' | 'annotation' | 'summary';

export interface KnowledgeCardWidgetData {
  variant: KnowledgeCardVariant;
  markdown: string;
  anchorWidgetId?: string;
  tags?: string[];
  masteryStatus?: WidgetMasteryStatus;
  clarifyCount?: number;
  supersededByIds?: string[];
  replacesWidgetId?: string;
}

export interface InteractiveWebWidgetData {
  /** Relative API URL serving cached standalone HTML with strict CSP */
  htmlUrl: string;
  description?: string;
  version: number;
  telemetry?: Record<string, unknown>;
  telemetryUpdatedAt?: string;
  masteryStatus?: WidgetMasteryStatus;
  clarifyCount?: number;
  supersededByIds?: string[];
  replacesWidgetId?: string;
}

export type QuizQuestionType = 'choice' | 'short-answer' | 'derivation';

export interface QuizQuestion {
  id: string;
  type: QuizQuestionType;
  prompt: string;
  options?: string[];
  hint?: string;
  userAnswer?: string;
}

export interface QuizWidgetData {
  targetLevel: 1 | 2 | 3;
  instructions?: string;
  questions: QuizQuestion[];
  status: 'pending' | 'submitted' | 'graded';
  feedback?: string;
  linkedSketchWidgetId?: string;
}

export interface NoteWidgetData {
  noteRelPath?: string;
  markdown: string;
  updatedAt?: string;
}

export interface WidgetBase {
  id: string;
  type: WidgetType;
  title: string;
  layout: WidgetLayout;
  createdAt: string;
  updatedAt: string;
  createdBy: 'system' | 'user' | 'ai';
  locked?: boolean;
  /** True when superseded/replaced via `?` clarify loop */
  collapsed?: boolean;
}

export interface AiChatWidget extends WidgetBase {
  type: 'ai-chat';
  data: AiChatWidgetData;
}

export interface SketchWidget extends WidgetBase {
  type: 'sketch';
  data: SketchWidgetData;
}

export interface InkGroupWidget extends WidgetBase {
  type: 'ink-group';
  data: InkGroupWidgetData;
}

export interface KnowledgeCardWidget extends WidgetBase {
  type: 'knowledge-card';
  data: KnowledgeCardWidgetData;
}

export interface InteractiveWebWidget extends WidgetBase {
  type: 'interactive-web';
  data: InteractiveWebWidgetData;
}

export interface QuizWidget extends WidgetBase {
  type: 'quiz';
  data: QuizWidgetData;
}

export interface NoteWidget extends WidgetBase {
  type: 'note';
  data: NoteWidgetData;
}

export type Widget =
  | AiChatWidget
  | SketchWidget
  | InkGroupWidget
  | KnowledgeCardWidget
  | InteractiveWebWidget
  | QuizWidget
  | NoteWidget;

export interface BoardViewport {
  x: number;
  y: number;
  zoom: number;
}

export interface ArchiveProposal {
  id: string;
  slug: string;
  nodeId: string;
  recommendedLevel: 1 | 2 | 3;
  summary: string;
  noteMarkdown: string;
  sketchWidgetIds: string[];
  rationale?: string;
  createdAt: string;
}

export interface BoardState {
  version: 1;
  slug: string;
  nodeId: string;
  revision: number;
  updatedAt: string;
  viewport: BoardViewport;
  widgets: Widget[];
  pendingArchive: ArchiveProposal | null;
}

// ---------------------------------------------------------------------------
// Home, Roadmaps & Global Review Pool (SRS)
// ---------------------------------------------------------------------------

export interface RecommendedNodePreview {
  id: string;
  code: string;
  title: string;
  estHours: number;
  onCriticalPath: boolean;
  downstreamCount: number;
}

export interface RoadmapCardSummary {
  slug: string;
  title: string;
  goal: string;
  path: string;
  targetLevel: MasteryLevel;
  targetMet: number;
  totalActive: number;
  readyCount: number;
  reviewDue: number;
  remainingHours: number;
  recommendedNext: RecommendedNodePreview[];
}

export interface ReviewPoolItem {
  id: string;
  kind: 'roadmap_node' | 'standalone_note';
  target: string;
  source: string;
  title: string;
  slug?: string;
  nodeId?: string;
  code?: string;
  level?: MasteryLevel;
  noteRel: string | null;
  retention: number | null;
  nextReviewAt: string | null;
  prompts: string[];
  summary?: string;
  noteExcerpt?: string;
}

export interface HomeSummaryResponse {
  asOf: string;
  vaultName: string;
  reviewPool: {
    dailyReviewCap: number;
    totalActiveItems: number;
    reviewDueTotal: number;
    deferredReviewsCount: number;
    todayReviews: ReviewPoolItem[];
    nextUpcoming: { date: string; count: number } | null;
    forecast30d: Record<string, number>;
  };
  roadmaps: RoadmapCardSummary[];
}

export interface RoadmapStage {
  id: string;
  code: string;
  title: string;
  total: number;
  started: number;
  targetMet: number;
  ready: number;
  reviewDue: number;
  estHoursTotal: number;
}

export interface UnmetPrereq {
  id: string;
  code: string;
  title?: string;
  need: MasteryLevel;
  have: MasteryLevel;
}

export interface RoadmapNode {
  id: string;
  code: string;
  title: string;
  stage: string;
  summary: string;
  level: MasteryLevel;
  effectiveLevel: MasteryLevel;
  derivedState: NodeDerivedState;
  statusOverride: 'waived' | 'pruned' | null;
  overrideReason: string | null;
  waivedLevel: MasteryLevel | null;
  reviewDue: boolean;
  retention: number | null;
  stabilityDays: number | null;
  lastReviewedAt: string | null;
  nextReviewAt: string | null;
  reviewCount: number;
  estHours: number;
  remainingHoursToTarget: number;
  downstreamCount: number;
  onCriticalPath: boolean;
  unmetPrereqs: UnmetPrereq[];
  softParents: string[];
  exitCriteria: Record<string, string>;
  noteRelPath: string | null;
  hasStudioBoard: boolean;
  hasSession: boolean;
}

export interface RoadmapEdge {
  id: string;
  from: string;
  to: string;
  type: 'hard' | 'soft';
  minLevel: MasteryLevel;
  reason?: string;
}

export interface RoadmapGraph {
  slug: string;
  title: string;
  goal: string;
  path: string;
  asOf: string;
  metrics: {
    targetLevel: MasteryLevel;
    totalActiveNodes: number;
    totalPrunedNodes: number;
    targetMetNodes: number;
    readyCount: number;
    lockedCount: number;
    reviewDueTotal: number;
    waivedCount: number;
    totalEstHours: number;
    remainingHoursToTarget: number;
  };
  stages: RoadmapStage[];
  nodes: RoadmapNode[];
  edges: RoadmapEdge[];
  criticalPathIds: string[];
  recommendedNextIds: string[];
}

// ---------------------------------------------------------------------------
// Workspace & Review API Payloads
// ---------------------------------------------------------------------------

export interface NodeNeighborSummary {
  id: string;
  code: string;
  title: string;
  level: MasteryLevel;
  derivedState: NodeDerivedState;
}

export interface NodeWorkspaceResponse {
  slug: string;
  topicTitle: string;
  node: RoadmapNode;
  parents: NodeNeighborSummary[];
  children: NodeNeighborSummary[];
  board: BoardState;
  noteMarkdown: string | null;
  sessionId: string | null;
  isFirstVisit: boolean;
}

export interface UpdateBoardRequest {
  expectedRevision?: number;
  viewport?: BoardViewport;
  widgets?: Widget[];
}

export interface IntentRequest {
  intent: IntentType;
  text?: string;
  targetLevel?: 1 | 2 | 3;
  /** Base64 PNG (raw or data URL) */
  imageBase64?: string;
  imageMimeType?: string;
  /** Base64 audio clip (raw or data URL) */
  audioBase64?: string;
  audioMimeType?: string;
  sketchWidgetId?: string;
  sketchRevision?: number;
  quizWidgetId?: string;
  quizAnswers?: Record<string, string>;
  widgetPrompt?: string;
  reviewTarget?: string;
  /** Target teaching widget ID and attempt counter for intent === 'clarify_widget' */
  widgetId?: string;
  clarifyAttempt?: number;
}

export interface IntentResponse {
  ok: boolean;
  turnId: string;
  sessionId: string;
  skipped?: boolean;
  reason?: string;
}

export interface ArchiveSketchInput {
  widgetId: string;
  title?: string;
  pngBase64: string;
}

export interface ArchiveConfirmRequest {
  proposalId?: string;
  level: 1 | 2 | 3;
  noteMarkdown: string;
  summary?: string;
  sketches?: ArchiveSketchInput[];
}

export interface ArchiveConfirmResponse {
  ok: boolean;
  noteRelPath: string;
  savedSketches: string[];
  assessOutput: string;
  buildOutput: string;
  node: RoadmapNode;
}

export interface OverrideRequest {
  state: OverrideState;
  waivedLevel?: 1 | 2 | 3;
  reason?: string;
}

export interface WidgetTelemetryRequest {
  widgetId: string;
  state: Record<string, unknown>;
}

export interface ReviewPoolResponse {
  asOf: string;
  dailyReviewCap: number;
  totalActiveItems: number;
  reviewDueTotal: number;
  deferredReviewsCount: number;
  items: ReviewPoolItem[];
  nextUpcoming: { date: string; count: number } | null;
}

export interface ReviewPoolGradeRequest {
  target: string;
  quality: ReviewQuality;
  note?: string;
}

export interface ReviewPoolGradeResponse {
  ok: boolean;
  target: string;
  quality: ReviewQuality;
  output: string;
  remainingDue: number;
}

export interface ReviewPoolObserveRequest {
  target: string;
  title: string;
  prompts?: string[];
  text?: string;
  imageBase64?: string;
  imageMimeType?: string;
}

export interface ReviewPoolObserveResponse {
  ok: boolean;
  feedback: string;
}

// ---------------------------------------------------------------------------
// Tiered Permissions & WebSocket Protocol
// ---------------------------------------------------------------------------

export interface PermissionOption {
  optionId: string;
  name: string;
  kind: 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always' | string;
}

export interface PermissionRequestEvent {
  requestId: string;
  roomKey: string;
  sessionId: string;
  toolName: string;
  title: string;
  description: string;
  command?: string;
  targetPath?: string;
  options: PermissionOption[];
  createdAt: string;
}

export interface PermissionResolveRequest {
  decision: 'allow_once' | 'allow_always' | 'reject';
  optionId?: string;
}

export type WsClientMessage =
  | { type: 'subscribe'; roomKey: string }
  | { type: 'unsubscribe'; roomKey: string }
  | { type: 'ping' };

export type WsEvent =
  | { type: 'connected'; serverTime: string }
  | { type: 'pong'; serverTime: string }
  | {
      type: 'board_patch';
      roomKey: string;
      board: BoardState;
      focusWidgetId?: string;
      highlightWidgetId?: string;
    }
  | {
      type: 'ai_turn_start';
      roomKey: string;
      turnId: string;
      intent: IntentType;
      messageId?: string;
      silent?: boolean;
    }
  | {
      type: 'ai_chunk';
      roomKey: string;
      turnId: string;
      messageId: string;
      delta: string;
      fullText: string;
    }
  | {
      type: 'ai_tool_event';
      roomKey: string;
      turnId: string;
      tool: ToolEventSummary;
    }
  | {
      type: 'ai_turn_end';
      roomKey: string;
      turnId: string;
      messageId?: string;
      stopReason?: string;
      silent?: boolean;
      error?: string;
    }
  | {
      type: 'observe_status';
      roomKey: string;
      state: ObserveState;
      sketchWidgetId?: string;
      revision?: number;
      note?: string;
    }
  | { type: 'archive_proposal'; roomKey: string; proposal: ArchiveProposal }
  | {
      type: 'archive_committed';
      roomKey: string;
      slug: string;
      nodeId: string;
      node: RoadmapNode;
      noteRelPath: string;
    }
  | { type: 'permission_request'; roomKey: string; request: PermissionRequestEvent }
  | { type: 'permission_resolved'; roomKey: string; requestId: string; decision: string }
  | { type: 'roadmap_updated'; slug: string }
  | { type: 'error'; roomKey?: string; message: string };

export interface HealthResponse {
  ok: boolean;
  version: string;
  vaultRoot: string;
  port: number;
  acpConnected: boolean;
  webDistAvailable: boolean;
  uptimeSec: number;
}
