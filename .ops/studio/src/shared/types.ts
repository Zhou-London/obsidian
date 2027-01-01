import type {
  AiChatWidget,
  BoardIntentRequest,
  BoardIntentResponse,
  BoardState,
  CardWidget,
  CardWidgetData,
  InkGroupWidget,
  InteractiveWebWidget,
  PluginWidget,
  SketchWidget,
  Widget,
} from 'open-board/core';

export type {
  AiChatWidget,
  BoardIntentResponse,
  BoardState,
  CardWidget,
  CardWidgetData,
  InkGroupWidget,
  InteractiveWebWidget,
  SketchWidget,
  Widget,
};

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

export interface QuizQuestion {
  id: string;
  type: 'choice' | 'short-answer' | 'derivation';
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

type NoteWidgetData = {
  noteRelPath?: string;
  markdown: string;
  updatedAt?: string;
};

export interface NoteWidget extends PluginWidget<'note', NoteWidgetData> {
  type: 'note';
  data: NoteWidgetData;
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

export type ArchiveWriteMode = 'replace' | 'append';

export interface ArchiveConfirmRequest {
  proposalId?: string;
  level: 1 | 2 | 3;
  noteMarkdown: string;
  summary?: string;
  sketches?: Array<{
    widgetId: string;
    title?: string;
    pngBase64: string;
  }>;
  writeMode?: ArchiveWriteMode;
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
  state: 'waived' | 'pruned' | 'none';
  waivedLevel?: 1 | 2 | 3;
  reason?: string;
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
  recommendedNext: Array<{
    id: string;
    code: string;
    title: string;
    estHours: number;
    onCriticalPath: boolean;
    downstreamCount: number;
  }>;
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

export type NoteSrsStatus = 'none' | 'active' | 'due' | 'paused';

export type NoteSrsAction = 'add' | 'pause' | 'resume' | 'remove';

export interface VaultNoteItem {
  path: string;
  title: string;
  folder: string;
  tags: string[];
  updatedAt: string;
  srsStatus: NoteSrsStatus;
  priority: 1 | 2 | 3 | null;
  retention: number | null;
  stabilityDays: number | null;
  nextReviewAt: string | null;
  reviewCount: number;
  prompts: string[];
}

export interface NoteFolderSummary {
  folder: string;
  label: string;
  noteCount: number;
  srsActiveCount: number;
  srsDueCount: number;
  latestUpdatedAt: string;
  latestNoteTitle: string;
}

export interface NotesSummary {
  totalNotes: number;
  srsActiveCount: number;
  srsDueCount: number;
  folders: NoteFolderSummary[];
}

export interface NotesListResponse {
  asOf: string;
  notesDir: string;
  totalNotes: number;
  srsActiveCount: number;
  srsDueCount: number;
  folders: NoteFolderSummary[];
  notes: VaultNoteItem[];
}

export interface NoteContentResponse {
  note: VaultNoteItem;
  markdown: string;
}

export interface NoteSrsMutationRequest {
  path: string;
  action: NoteSrsAction;
  prompts?: string[];
  priority?: 1 | 2 | 3;
}

export interface NoteSrsMutationResponse {
  ok: boolean;
  output: string;
  note: VaultNoteItem;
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
  notesSummary: NotesSummary;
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
  unmetPrereqs: Array<{
    id: string;
    code: string;
    title?: string;
    need: MasteryLevel;
    have: MasteryLevel;
  }>;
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
  agentId?: string;
}

export interface ReviewPoolObserveResponse {
  ok: boolean;
  feedback: string;
}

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
