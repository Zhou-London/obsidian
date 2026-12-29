/**
 * Shared TypeScript contracts for the `@open-board/plugin-vault-study` plugin (Server + Web).
 * Zero runtime exports so both Node ESM and Vite/React can `import type` cleanly.
 */

import type {
  AiChatWidget,
  BoardIntentRequest,
  BoardIntentResponse,
  BoardState,
  BoardViewport,
  CardWidget,
  CardWidgetData,
  ChatAttachment,
  ChatMessage,
  InkGroupWidget,
  InteractiveWebWidget,
  PluginWidget,
  SketchWidget,
  Widget,
  WidgetBase,
  WidgetLayout,
} from '@open-board/core';

export type {
  AiChatWidget,
  BoardIntentRequest,
  BoardIntentResponse,
  BoardState,
  BoardViewport,
  CardWidget,
  CardWidgetData,
  ChatAttachment,
  ChatMessage,
  InkGroupWidget,
  InteractiveWebWidget,
  PluginWidget,
  SketchWidget,
  Widget,
  WidgetBase,
  WidgetLayout,
};

// ---------------------------------------------------------------------------
// Vault Mastery & SRS Domain Primitives
// ---------------------------------------------------------------------------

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

export type WidgetMasteryStatus = 'unread' | 'understood' | 'confused';

export type VaultIntentType =
  | 'enter_node'
  | 'chat'
  | 'start_test'
  | 'generate_widget'
  | 'pen_idle_observe'
  | 'challenge_advanced'
  | 'review_item'
  | 'clarify_widget';

// ---------------------------------------------------------------------------
// Vault-Specific Board Widgets (Quiz & Note)
// ---------------------------------------------------------------------------

export type QuizQuestionType = 'choice' | 'short-answer' | 'derivation';

export interface QuizQuestion {
  id: string;
  type: QuizQuestionType;
  prompt: string;
  options?: string[];
  hint?: string;
  userAnswer?: string;
}

export type QuizWidgetData = {
  targetLevel: 1 | 2 | 3;
  instructions?: string;
  questions: QuizQuestion[];
  status: 'pending' | 'submitted' | 'graded';
  feedback?: string;
  linkedSketchWidgetId?: string;
};

export interface QuizWidget extends PluginWidget<'quiz', QuizWidgetData> {
  type: 'quiz';
  data: QuizWidgetData;
}

export type NoteWidgetData = {
  noteRelPath?: string;
  markdown: string;
  updatedAt?: string;
};

export interface NoteWidget extends PluginWidget<'note', NoteWidgetData> {
  type: 'note';
  data: NoteWidgetData;
}

// ---------------------------------------------------------------------------
// Archive Proposal & Commit Contracts
// ---------------------------------------------------------------------------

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
// Workspace, Intent & Review Pool API Payloads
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
  boardId: string;
  topicTitle: string;
  node: RoadmapNode;
  parents: NodeNeighborSummary[];
  children: NodeNeighborSummary[];
  board: BoardState;
  noteMarkdown: string | null;
  sessionId: string | null;
  isFirstVisit: boolean;
}

export interface VaultIntentRequest extends BoardIntentRequest {
  intent: VaultIntentType;
  text?: string;
  targetLevel?: 1 | 2 | 3;
  imageBase64?: string;
  imageMimeType?: string;
  audioBase64?: string;
  audioMimeType?: string;
  sketchWidgetId?: string;
  sketchRevision?: number;
  quizWidgetId?: string;
  quizAnswers?: Record<string, string>;
  widgetPrompt?: string;
  reviewTarget?: string;
  widgetId?: string;
  clarifyAttempt?: number;
  agentId?: string;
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
// Plugin WebSocket Event Payloads (inside WsEvent `plugin_event`)
// ---------------------------------------------------------------------------

export interface VaultArchiveProposalEventPayload {
  proposal: ArchiveProposal;
}

export interface VaultArchiveCommittedEventPayload {
  slug: string;
  nodeId: string;
  node: RoadmapNode;
  noteRelPath: string;
}

export interface VaultRoadmapUpdatedEventPayload {
  slug: string;
}
