import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  AiChatWidget,
  BoardState,
  CardWidget,
  InkGroupWidget,
  InteractiveWebWidget,
  SketchWidget,
  Widget,
} from '@open-board/core';
import type {
  McpToolCallResult,
  McpToolDefinition,
  PermissionHookInput,
  PermissionHookResult,
  PluginRouteContext,
  ServerBoardPlugin,
  ServerPluginRuntimeApi,
} from '@open-board/core/server';
import type {
  ArchiveConfirmRequest,
  ArchiveProposal,
  NodeWorkspaceResponse,
  NoteWidget,
  OverrideRequest,
  QuizQuestion,
  QuizWidget,
  ReviewPoolGradeRequest,
  ReviewPoolObserveRequest,
  ReviewPoolObserveResponse,
  VaultArchiveCommittedEventPayload,
  VaultArchiveProposalEventPayload,
  VaultIntentRequest,
  VaultIntentType,
  VaultRoadmapUpdatedEventPayload,
} from '../shared/types.js';
import {
  buildReviewObservePrompt,
  buildVaultIntentPrompt,
  buildVaultSystemContextPrompt,
} from './prompts.js';
import { assertPathInside, validateVaultRoot, VaultService } from './vault.js';

export const VAULT_PLUGIN_ID = 'vault-study';
export const VAULT_BOARD_PREFIX = 'vault:';

const SLUG_RE = /^[a-z0-9][a-z0-9-]*$/;
const NODE_ID_RE = /^[a-z0-9][a-z0-9_-]*$/;
const ROUTE_PREFIX = '/api/plugins/vault-study';

const VALID_INTENTS = new Set<VaultIntentType>([
  'enter_node',
  'chat',
  'start_test',
  'generate_widget',
  'pen_idle_observe',
  'challenge_advanced',
  'review_item',
  'clarify_widget',
]);

const SHELL_METACHARS_RE = /[;&|`$><\n\r]/;
const SAFE_VAULTCTL_CMD_RE =
  /^(?:python3|\/usr\/bin\/python3)\s+(?:\.\/)?\.ops\/bin\/vaultctl\.py\s+(?:today|srs|learn|build)(?:\s+(?:"[^";&|`$><\n\r\\]*"|'[^';&|`$><\n\r]*'|[^\s;&|`$><"']+))*$/;
const WRITE_TOOL_NAMES = new Set([
  'write_file',
  'edit_file',
  'write_to_file',
  'replace_file_content',
  'multi_replace_file_content',
]);
const EXEC_TOOL_NAMES = new Set(['run_command', 'bash', 'shell', 'execute', 'terminal']);
const VAULT_OR_STUDIO_MCP_RE = /^(?:mcp__[a-z0-9_-]+__)?(?:vault|studio)_[a-z0-9_]+$/i;

const ASSET_MIME_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.gif': 'image/gif',
  '.pdf': 'application/pdf',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
};

const GRID_STEP = 8;
const PLACEMENT_MARGIN = 24;

class PluginHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'PluginHttpError';
    this.status = status;
  }
}

export function makeVaultBoardId(slug: string, nodeId: string): string {
  return `${VAULT_BOARD_PREFIX}${slug}/${nodeId}`;
}

export function parseVaultBoardId(boardId: string): { slug: string; nodeId: string } | null {
  if (!boardId.startsWith(VAULT_BOARD_PREFIX)) return null;
  const rest = boardId.slice(VAULT_BOARD_PREFIX.length);
  const slashIdx = rest.indexOf('/');
  if (slashIdx <= 0 || slashIdx === rest.length - 1) return null;
  const slug = rest.slice(0, slashIdx);
  const nodeId = rest.slice(slashIdx + 1);
  if (!SLUG_RE.test(slug) || !NODE_ID_RE.test(nodeId)) return null;
  return { slug, nodeId };
}

function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    throw new PluginHttpError(400, 'Malformed URI component');
  }
}

function stripDataUrlPrefix(raw: string): { mimeType?: string; base64: string } {
  const match = raw.match(/^data:([^,;]+)(?:;[^,]*)?;base64,([\s\S]+)$/i);
  if (match) {
    return { mimeType: match[1].trim(), base64: match[2].replace(/\s+/g, '') };
  }
  return { base64: raw.replace(/\s+/g, '') };
}

function isPathInsideDir(parentDir: string, targetPath: string): boolean {
  const parent = path.resolve(parentDir);
  const target = path.resolve(targetPath);
  return target === parent || target.startsWith(parent + path.sep);
}

function sanitizeWidgetId(raw: unknown, prefix: string): string {
  if (typeof raw === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(raw.trim())) {
    return raw.trim();
  }
  return `${prefix}-${crypto.randomBytes(4).toString('hex')}`;
}

function snap8(v: number): number {
  return Math.round(v / GRID_STEP) * GRID_STEP;
}

function rectsOverlap(
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number },
  margin = PLACEMENT_MARGIN,
): boolean {
  return !(
    a.x + a.w + margin <= b.x ||
    b.x + b.w + margin <= a.x ||
    a.y + a.h + margin <= b.y ||
    b.y + b.h + margin <= a.y
  );
}

function findNonOverlappingPosition(
  widgets: Widget[],
  w: number,
  h: number,
  anchorWidgetId?: string,
): { x: number; y: number } {
  const width = Math.max(240, snap8(w));
  const height = Math.max(160, snap8(h));
  const activeBoxes = widgets
    .filter((item) => !item.layout.minimized && !item.collapsed)
    .map((item) => ({
      id: item.id,
      x: item.layout.x,
      y: item.layout.y,
      w: item.layout.w,
      h: item.layout.h,
    }));

  const fits = (x: number, y: number): boolean => {
    if (x < 24 || y < 24) return false;
    const candidate = { x, y, w: width, h: height };
    return !activeBoxes.some((box) => rectsOverlap(candidate, box));
  };

  if (anchorWidgetId) {
    const anchorWidget = widgets.find((item) => item.id === anchorWidgetId);
    if (anchorWidget) {
      const anchor = anchorWidget.layout;
      const candidates = [
        { x: snap8(anchor.x + anchor.w + PLACEMENT_MARGIN), y: snap8(anchor.y) },
        { x: snap8(anchor.x), y: snap8(anchor.y + anchor.h + PLACEMENT_MARGIN) },
        { x: snap8(anchor.x - width - PLACEMENT_MARGIN), y: snap8(anchor.y) },
        { x: snap8(anchor.x), y: snap8(anchor.y - height - PLACEMENT_MARGIN) },
      ];
      for (const pos of candidates) {
        if (fits(pos.x, pos.y)) return pos;
      }
    }
  }

  const startX = 448;
  const maxX = 1120;
  const maxY = 4096;
  for (let y = 24; y <= maxY; y += 32) {
    for (let x = startX; x <= maxX; x += 32) {
      const sx = snap8(x);
      const sy = snap8(y);
      if (fits(sx, sy)) return { x: sx, y: sy };
    }
  }

  const maxBottom = activeBoxes.reduce((acc, b) => Math.max(acc, b.y + b.h), 24);
  return { x: startX, y: snap8(maxBottom + PLACEMENT_MARGIN) };
}

function nextZIndex(widgets: Widget[]): number {
  return widgets.reduce((max, w) => Math.max(max, w.layout.z ?? 0), 0) + 1;
}

function isQuizWidget(w: Widget): w is QuizWidget {
  return w.type === 'quiz';
}

function isNoteWidget(w: Widget): w is NoteWidget {
  return w.type === 'note';
}

function isCardOrWebWidget(w: Widget): w is CardWidget | InteractiveWebWidget {
  return w.type === 'card' || w.type === 'knowledge-card' || w.type === 'interactive-web';
}

function isDrawingWidget(w: Widget): w is InkGroupWidget | SketchWidget {
  return w.type === 'ink-group' || w.type === 'sketch';
}

function createDefaultAiChatWidget(now: string): AiChatWidget {
  return {
    id: 'w-ai-chat',
    type: 'ai-chat',
    title: 'AI 学习助手',
    layout: { x: 24, y: 24, w: 400, h: 624, z: 1 },
    createdAt: now,
    updatedAt: now,
    createdBy: 'system',
    data: {
      messages: [],
      observeEnabled: true,
      observeState: 'idle',
      activeTurnId: null,
    },
  };
}

function createDefaultNoteWidget(
  now: string,
  markdown: string,
  noteRelPath: string | null | undefined,
  layout: { x: number; y: number; w: number; h: number; z: number },
): NoteWidget {
  return {
    id: 'w-note-main',
    type: 'note',
    title: '节点笔记',
    layout,
    createdAt: now,
    updatedAt: now,
    createdBy: 'system',
    data: {
      noteRelPath: noteRelPath ?? undefined,
      markdown,
      updatedAt: now,
    },
  };
}

function buildWidgetHtmlUrl(boardId: string, widgetId: string): string {
  return `/api/boards/${encodeURIComponent(boardId)}/widgets/${encodeURIComponent(widgetId)}/html`;
}

function buildPushQuizDefinition(name: string): McpToolDefinition {
  return {
    name,
    description:
      'Place or update an interactive mastery test card (了解 / 基础知识 / 进阶) on the active Vault learning whiteboard.',
    inputSchema: {
      type: 'object',
      properties: {
        boardId: {
          type: 'string',
          description:
            'Optional Vault boardId (e.g. "vault:<slug>/<nodeId>"). Omit to target the active learning board.',
        },
        widgetId: { type: 'string', description: 'Optional existing quiz widget ID to update.' },
        title: { type: 'string', description: 'Quiz card title.' },
        targetLevel: {
          type: 'integer',
          enum: [1, 2, 3],
          description: '1=了解, 2=基础知识, 3=进阶.',
        },
        instructions: { type: 'string', description: 'Brief instructions for the learner.' },
        questions: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              type: { type: 'string', enum: ['choice', 'short-answer', 'derivation'] },
              prompt: { type: 'string' },
              options: { type: 'array', items: { type: 'string' } },
              hint: { type: 'string' },
            },
            required: ['type', 'prompt'],
          },
        },
        openSketchPad: {
          type: 'boolean',
          description:
            'Optional flag to link an existing sketch/ink-group widget on the whiteboard.',
        },
      },
      required: ['questions'],
    },
  };
}

function buildProposeArchiveDefinition(name: string): McpToolDefinition {
  return {
    name,
    description:
      'Submit a mastery archive proposal ONLY AFTER verifying genuine learner answers. Prompts the user to review & confirm saving the Obsidian note, exporting sketches, and lighting up the roadmap node.',
    inputSchema: {
      type: 'object',
      properties: {
        boardId: {
          type: 'string',
          description:
            'Optional Vault boardId (e.g. "vault:<slug>/<nodeId>"). Omit to target the active learning board.',
        },
        recommendedLevel: {
          type: 'integer',
          enum: [1, 2, 3],
          description: 'Recommended mastery level: 1=了解, 2=基础知识, 3=进阶.',
        },
        summary: {
          type: 'string',
          description: 'One-sentence summary of test performance & key takeaway.',
        },
        noteMarkdown: {
          type: 'string',
          description:
            'Clean structured Markdown note body (without YAML frontmatter or nav block).',
        },
        sketchWidgetIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional sketch widget IDs worth exporting into the note.',
        },
        rationale: { type: 'string', description: 'Optional concise grading rationale.' },
      },
      required: ['recommendedLevel', 'summary', 'noteMarkdown'],
    },
  };
}

function mcpOk(payload: Record<string, unknown>): McpToolCallResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
  };
}

function mcpError(message: string): McpToolCallResult {
  return {
    isError: true,
    content: [{ type: 'text', text: JSON.stringify({ ok: false, error: message }) }],
  };
}

export function createVaultStudyServerPlugin(): ServerBoardPlugin {
  let cachedAllowedWriteDirs: string[] = [];
  let lastActiveVaultBoardId: string | null = null;

  return {
    id: VAULT_PLUGIN_ID,
    name: 'Vault 学习',
    description: 'Obsidian 知识库路线图、艾宾浩斯遗忘池、测试验收与归档闭环',
    navLabel: 'Vault 学习',
    basePath: '/vault',

    async validateConfig(
      config: Record<string, unknown>,
    ): Promise<{ ok: true } | { ok: false; error: string }> {
      const vaultRoot = typeof config.vaultRoot === 'string' ? config.vaultRoot : '';
      const res = await validateVaultRoot(vaultRoot);
      if (!res.ok) {
        return { ok: false, error: res.error };
      }
      return { ok: true };
    },

    async activate(api: ServerPluginRuntimeApi, config: Record<string, unknown>): Promise<void> {
      const vaultRootInput = typeof config.vaultRoot === 'string' ? config.vaultRoot : '';
      const validation = await validateVaultRoot(vaultRootInput);
      if (!validation.ok) {
        throw new Error(validation.error);
      }

      const vaultRoot = validation.resolvedPath;
      const vault = new VaultService(vaultRoot);
      lastActiveVaultBoardId = null;

      const refreshAllowedWriteDirs = async (): Promise<void> => {
        try {
          const roadmaps = await vault.discoverRoadmaps();
          const dirs: string[] = [];
          for (const topicDir of roadmaps.values()) {
            dirs.push(path.resolve(topicDir, 'notes'));
            dirs.push(path.resolve(topicDir, '.roadmap', 'studio'));
          }
          cachedAllowedWriteDirs = dirs;
        } catch {
          // retain previous cache on transient errors
        }
      };

      await refreshAllowedWriteDirs();

      const resolveToolBoardId = (args: Record<string, unknown>): string => {
        for (const candidate of [args.boardId, args._boardId, args.roomKey]) {
          if (typeof candidate === 'string' && candidate.trim().startsWith(VAULT_BOARD_PREFIX)) {
            return candidate.trim();
          }
        }
        if (typeof args.slug === 'string' && typeof args.nodeId === 'string') {
          const slug = args.slug.trim();
          const nodeId = args.nodeId.trim();
          if (slug && nodeId) return makeVaultBoardId(slug, nodeId);
        }
        if (lastActiveVaultBoardId) {
          return lastActiveVaultBoardId;
        }
        throw new Error(
          'No active Vault learning board found. Provide boardId (e.g. "vault:<slug>/<nodeId>").',
        );
      };

      // ---------------------------------------------------------------------
      // 1. Storage Adapter (`vault:<slug>/<nodeId>` -> `<topicDir>/.roadmap/studio/<nodeId>`)
      // ---------------------------------------------------------------------
      api.registerStorageAdapter({
        prefix: VAULT_BOARD_PREFIX,

        async resolveBoardDir(boardId: string): Promise<string | null> {
          const parsed = parseVaultBoardId(boardId);
          if (!parsed) return null;
          vault.validateNodeId(parsed.nodeId);
          const topicDir = await vault.getTopicDir(parsed.slug);
          const studioRoot = path.join(topicDir, '.roadmap', 'studio');
          return assertPathInside(studioRoot, path.join(studioRoot, parsed.nodeId));
        },

        async resolveBoardCwd(boardId: string): Promise<string | null> {
          return parseVaultBoardId(boardId) ? vaultRoot : null;
        },

        buildWidgetHtmlUrl,

        async normalizeLoadedBoard(boardId: string, board: BoardState): Promise<BoardState> {
          const parsed = parseVaultBoardId(boardId);
          if (!parsed) return board;

          const slug = board.slug || parsed.slug;
          const nodeId = board.nodeId || parsed.nodeId;
          const now = board.updatedAt || new Date().toISOString();

          let nodeTitle: string | undefined;
          let noteMarkdown: string | null = null;
          let noteRelPath: string | null = null;
          let sessionId = board.sessionId ?? null;

          try {
            const nodeCtx = await vault.getNodeContext(slug, nodeId);
            nodeTitle = `${nodeCtx.node.code} · ${nodeCtx.node.title}`;
            noteMarkdown = nodeCtx.noteMarkdown;
            noteRelPath = nodeCtx.node.noteRelPath;
            if (!sessionId) {
              sessionId = await vault.getNodeSessionId(nodeCtx.topicDir, nodeId);
            }
          } catch {
            // best-effort enrichment when loading board metadata
          }

          let widgets: Widget[] = Array.isArray(board.widgets)
            ? board.widgets.map((w) => {
                // Rewrite legacy Vault Study `/api/nodes/<slug>/<nodeId>/widgets/<id>/html` URLs
                if (w.type === 'interactive-web') {
                  const webWidget = w as InteractiveWebWidget;
                  if (webWidget.data?.htmlUrl?.startsWith('/api/nodes/')) {
                    return {
                      ...webWidget,
                      data: {
                        ...webWidget.data,
                        htmlUrl: buildWidgetHtmlUrl(boardId, webWidget.id),
                      },
                    };
                  }
                }
                return w;
              })
            : [];

          if (widgets.length === 0) {
            widgets = [createDefaultAiChatWidget(now)];
            if (noteMarkdown && noteMarkdown.trim().length > 0) {
              widgets.push(
                createDefaultNoteWidget(now, noteMarkdown, noteRelPath, {
                  x: 448,
                  y: 24,
                  w: 552,
                  h: 520,
                  z: 2,
                }),
              );
            }
          } else {
            // For fresh unpersisted boards created via Core `createEmptyBoard`, localize chat title & hydrate note
            if (board.revision === 0) {
              widgets = widgets.map((w) => {
                if (
                  w.type === 'ai-chat' &&
                  w.title === 'AI 对话' &&
                  (w as AiChatWidget).data.messages.length === 0
                ) {
                  return { ...w, title: 'AI 学习助手' };
                }
                return w;
              });
              if (
                noteMarkdown &&
                noteMarkdown.trim().length > 0 &&
                !widgets.some((w) => isNoteWidget(w))
              ) {
                widgets.push(
                  createDefaultNoteWidget(now, noteMarkdown, noteRelPath, {
                    x: 448,
                    y: 24,
                    w: 552,
                    h: 520,
                    z: nextZIndex(widgets),
                  }),
                );
              }
            }

            // Sync existing note widget content if the underlying Obsidian note changed
            if (noteMarkdown && noteMarkdown.trim().length > 0) {
              widgets = widgets.map((w) => {
                if (!isNoteWidget(w)) return w;
                return {
                  ...w,
                  data: {
                    ...w.data,
                    markdown: noteMarkdown,
                    noteRelPath: noteRelPath ?? w.data.noteRelPath,
                  },
                };
              });
            }
          }

          const title =
            !board.title || board.title === '新白板会话' ? (nodeTitle ?? board.title) : board.title;

          return {
            ...board,
            version: 1,
            boardId,
            title,
            pluginId: VAULT_PLUGIN_ID,
            slug,
            nodeId,
            cwd: board.cwd || vaultRoot,
            sessionId,
            pendingArchive: board.pendingArchive ?? null,
            widgets,
          };
        },
      });

      // ---------------------------------------------------------------------
      // 2. Permission Hook (Tiered auto-allow for Vault Study operations)
      // ---------------------------------------------------------------------
      api.registerPermissionHook((input: PermissionHookInput): PermissionHookResult | null => {
        const lowerTool = input.toolName.trim().toLowerCase();
        const explicit = input.explicitToolName.trim().toLowerCase();
        const kind = input.kind.trim().toLowerCase();

        const isExecOrDelete =
          Boolean(input.command) ||
          kind === 'execute' ||
          kind === 'delete' ||
          EXEC_TOOL_NAMES.has(lowerTool) ||
          EXEC_TOOL_NAMES.has(explicit);
        const isWriteOrEdit =
          kind === 'edit' ||
          kind === 'write' ||
          WRITE_TOOL_NAMES.has(lowerTool) ||
          WRITE_TOOL_NAMES.has(explicit);

        // 1) Auto-allow vault_* / studio_* MCP tools (never bypass exec/delete/write/edit)
        if (!isExecOrDelete && !isWriteOrEdit) {
          const isVaultOrStudioMcp =
            input.serverName === 'studio' ||
            VAULT_OR_STUDIO_MCP_RE.test(explicit) ||
            VAULT_OR_STUDIO_MCP_RE.test(lowerTool);
          if (isVaultOrStudioMcp) {
            return { action: 'allow', reason: 'vault_study_mcp_tool' };
          }
        }

        const inVaultScope =
          Boolean(input.boardId?.startsWith(VAULT_BOARD_PREFIX)) ||
          isPathInsideDir(vaultRoot, input.cwd);
        if (!inVaultScope) {
          return null;
        }

        // 2) Auto-allow single-command `python3 .ops/bin/vaultctl.py (today|srs|learn|build) ...` (no shell metacharacters)
        if (isExecOrDelete && kind !== 'delete' && input.command) {
          const cmd = input.command.trim();
          if (!SHELL_METACHARS_RE.test(cmd) && SAFE_VAULTCTL_CMD_RE.test(cmd)) {
            return { action: 'allow', reason: 'safe_vaultctl_command' };
          }
        }

        // 3) In `ask` mode, auto-allow file writes strictly inside `<topicDir>/notes/` or `<topicDir>/.roadmap/studio/`
        if (input.permissionMode === 'ask' && isWriteOrEdit && input.resolvedPath) {
          if (
            isPathInsideDir(vaultRoot, input.resolvedPath) &&
            cachedAllowedWriteDirs.some((allowed) => isPathInsideDir(allowed, input.resolvedPath!))
          ) {
            return { action: 'allow', reason: 'allowed_vault_notes_or_studio_write' };
          }
        }

        return null;
      });

      // ---------------------------------------------------------------------
      // 3. Prompt Hook (Concise Vault node context + mastery rubric)
      // ---------------------------------------------------------------------
      api.registerPromptHook(async ({ board }) => {
        if (!board.boardId.startsWith(VAULT_BOARD_PREFIX)) return null;
        const parsed = parseVaultBoardId(board.boardId);
        if (!parsed) return null;
        lastActiveVaultBoardId = board.boardId;
        try {
          const nodeCtx = await vault.getNodeContext(parsed.slug, parsed.nodeId);
          return buildVaultSystemContextPrompt({
            slug: parsed.slug,
            topicTitle: nodeCtx.graph.title,
            node: nodeCtx.node,
            parents: nodeCtx.parents,
            children: nodeCtx.children,
            board,
            noteMarkdown: nodeCtx.noteMarkdown,
          });
        } catch {
          return null;
        }
      });

      // ---------------------------------------------------------------------
      // 4. MCP Tools: `vault_push_quiz` (+ `studio_push_quiz`) &
      //    `vault_propose_archive` (+ `studio_propose_archive`)
      // ---------------------------------------------------------------------
      const handlePushQuiz = async (
        args: Record<string, unknown>,
      ): Promise<McpToolCallResult> => {
        try {
          const boardId = resolveToolBoardId(args);
          const rawQuestions = Array.isArray(args.questions) ? args.questions : [];
          if (rawQuestions.length === 0) {
            throw new Error('questions array must not be empty');
          }

          const targetLevelNum = Number(args.targetLevel ?? 2);
          const targetLevel: 1 | 2 | 3 =
            targetLevelNum === 1 ? 1 : targetLevelNum === 3 ? 3 : 2;
          const defaultTitle =
            targetLevel === 3 ? '进阶测试' : targetLevel === 1 ? '了解测试' : '基础知识测试';
          const title =
            typeof args.title === 'string' && args.title.trim() ? args.title.trim() : defaultTitle;
          const instructions =
            typeof args.instructions === 'string' ? args.instructions.trim() : undefined;
          const openSketchPad = args.openSketchPad !== false;

          const questions: QuizQuestion[] = rawQuestions.map((q, idx) => {
            const obj = (q ?? {}) as Record<string, unknown>;
            const rawType = String(obj.type ?? 'short-answer');
            const type: QuizQuestion['type'] =
              rawType === 'choice' || rawType === 'derivation' ? rawType : 'short-answer';
            return {
              id: typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : `q${idx + 1}`,
              type,
              prompt: String(obj.prompt ?? '').trim(),
              options: Array.isArray(obj.options)
                ? obj.options.map((o) => String(o))
                : undefined,
              hint: typeof obj.hint === 'string' ? obj.hint : undefined,
            };
          });

          const now = new Date().toISOString();
          const board = await api.loadBoard(boardId);

          let linkedSketchId: string | undefined;
          if (openSketchPad) {
            const existingDrawing = board.widgets.find(
              (w) => !w.collapsed && isDrawingWidget(w),
            );
            if (existingDrawing) {
              linkedSketchId = existingDrawing.id;
            }
          }

          const existingQuiz =
            typeof args.widgetId === 'string'
              ? board.widgets.find((w): w is QuizWidget => w.id === args.widgetId && isQuizWidget(w))
              : undefined;

          let quizWidget: QuizWidget;
          if (existingQuiz) {
            quizWidget = {
              ...existingQuiz,
              title,
              collapsed: false,
              updatedAt: now,
              layout: {
                ...existingQuiz.layout,
                z: nextZIndex(board.widgets),
              },
              data: {
                targetLevel,
                instructions,
                questions,
                status: 'pending',
                linkedSketchWidgetId: linkedSketchId,
              },
            };
          } else {
            const pos = findNonOverlappingPosition(board.widgets, 480, 480, linkedSketchId);
            const quizId = sanitizeWidgetId(args.widgetId, 'w-quiz');
            quizWidget = {
              id: quizId,
              type: 'quiz',
              title,
              layout: { x: pos.x, y: pos.y, w: 480, h: 480, z: nextZIndex(board.widgets) },
              createdAt: now,
              updatedAt: now,
              createdBy: 'ai',
              data: {
                targetLevel,
                instructions,
                questions,
                status: 'pending',
                linkedSketchWidgetId: linkedSketchId,
              },
            };
          }

          const savedBoard = await api.upsertWidget(boardId, quizWidget, true, true);
          return mcpOk({
            ok: true,
            boardId,
            widgetId: quizWidget.id,
            linkedSketchWidgetId: linkedSketchId ?? null,
            questionCount: questions.length,
            revision: savedBoard.revision,
          });
        } catch (err) {
          return mcpError(err instanceof Error ? err.message : String(err));
        }
      };

      const handleProposeArchive = async (
        args: Record<string, unknown>,
      ): Promise<McpToolCallResult> => {
        try {
          const boardId = resolveToolBoardId(args);
          const parsed = parseVaultBoardId(boardId);
          if (!parsed) {
            throw new Error(`Invalid Vault boardId: ${boardId}`);
          }

          const rawLevel = Number(args.recommendedLevel ?? 2);
          const recommendedLevel: 1 | 2 | 3 = rawLevel === 1 ? 1 : rawLevel === 3 ? 3 : 2;
          const summary = String(args.summary ?? '').trim();
          const noteMarkdown = String(args.noteMarkdown ?? '').trim();
          if (!summary || !noteMarkdown) {
            throw new Error('summary and noteMarkdown are required');
          }
          const sketchWidgetIds = Array.isArray(args.sketchWidgetIds)
            ? args.sketchWidgetIds.map((s) => String(s).trim()).filter(Boolean)
            : [];
          const rationale =
            typeof args.rationale === 'string' && args.rationale.trim()
              ? args.rationale.trim()
              : undefined;

          const now = new Date().toISOString();
          const proposal: ArchiveProposal = {
            id: `arch_${crypto.randomBytes(6).toString('hex')}`,
            slug: parsed.slug,
            nodeId: parsed.nodeId,
            recommendedLevel,
            summary,
            noteMarkdown,
            sketchWidgetIds,
            rationale,
            createdAt: now,
          };

          const board = await api.loadBoard(boardId);
          const nextWidgets: Widget[] = board.widgets.map((w) => {
            if (isQuizWidget(w) && w.data.status !== 'graded') {
              return {
                ...w,
                updatedAt: now,
                data: {
                  ...w.data,
                  status: 'graded' as const,
                  feedback: summary,
                },
              };
            }
            return w;
          });

          const savedBoard = await api.saveBoard(boardId, {
            ...board,
            pendingArchive: proposal,
            widgets: nextWidgets,
          });

          api.broadcast(boardId, {
            type: 'board_patch',
            roomKey: boardId,
            board: savedBoard,
          });
          api.broadcast(boardId, {
            type: 'plugin_event',
            pluginId: VAULT_PLUGIN_ID,
            roomKey: boardId,
            eventType: 'archive_proposal',
            payload: { proposal } satisfies VaultArchiveProposalEventPayload,
          });

          return mcpOk({
            ok: true,
            boardId,
            proposalId: proposal.id,
            awaitingUserConfirmation: true,
            recommendedLevel,
          });
        } catch (err) {
          return mcpError(err instanceof Error ? err.message : String(err));
        }
      };

      api.registerMcpTool({
        definition: buildPushQuizDefinition('vault_push_quiz'),
        handler: handlePushQuiz,
      });
      api.registerMcpTool({
        definition: buildPushQuizDefinition('studio_push_quiz'),
        handler: handlePushQuiz,
      });
      api.registerMcpTool({
        definition: buildProposeArchiveDefinition('vault_propose_archive'),
        handler: handleProposeArchive,
      });
      api.registerMcpTool({
        definition: buildProposeArchiveDefinition('studio_propose_archive'),
        handler: handleProposeArchive,
      });

      // ---------------------------------------------------------------------
      // 5. HTTP Routes under `/api/plugins/vault-study/...`
      // ---------------------------------------------------------------------
      const handleRouteInner = async (ctx: PluginRouteContext): Promise<boolean> => {
        const { pathname, method, url } = ctx;
        if (pathname !== ROUTE_PREFIX && !pathname.startsWith(`${ROUTE_PREFIX}/`)) {
          return false;
        }
        const subPath = pathname.slice(ROUTE_PREFIX.length) || '/';

        // GET /api/plugins/vault-study/home
        if (subPath === '/home' && method === 'GET') {
          const asOf = url.searchParams.get('date') ?? undefined;
          const home = await vault.getHomeSummary(asOf);
          void refreshAllowedWriteDirs();
          ctx.sendJson(200, home);
          return true;
        }

        // GET /api/plugins/vault-study/review-pool
        if (subPath === '/review-pool' && method === 'GET') {
          const asOf = url.searchParams.get('date') ?? undefined;
          const pool = await vault.getReviewPool(asOf);
          ctx.sendJson(200, pool);
          return true;
        }

        // POST /api/plugins/vault-study/review-pool/grade
        if (subPath === '/review-pool/grade' && method === 'POST') {
          const body = await ctx.readJsonBody<ReviewPoolGradeRequest>();
          const graded = await vault.gradeReviewItem(body);
          if (body.target?.includes('/') && !body.target.endsWith('.md')) {
            const slug = body.target.split('/', 1)[0];
            api.broadcastAll({
              type: 'plugin_event',
              pluginId: VAULT_PLUGIN_ID,
              roomKey: 'global',
              eventType: 'roadmap_updated',
              payload: { slug } satisfies VaultRoadmapUpdatedEventPayload,
            });
          }
          ctx.sendJson(200, graded);
          return true;
        }

        // POST /api/plugins/vault-study/review-pool/observe
        if (subPath === '/review-pool/observe' && method === 'POST') {
          const body = await ctx.readJsonBody<ReviewPoolObserveRequest>();
          if (!body.target?.trim() || !body.title?.trim()) {
            throw new PluginHttpError(400, 'target and title are required');
          }
          const excerpt = await vault.readNoteExcerptForTarget(body.target.trim());
          const promptText = buildReviewObservePrompt(body, excerpt);

          let imageBase64: string | undefined;
          let imageMimeType: string | undefined;
          if (body.imageBase64) {
            const decoded = stripDataUrlPrefix(body.imageBase64);
            imageBase64 = decoded.base64;
            imageMimeType = body.imageMimeType ?? decoded.mimeType ?? 'image/png';
          }

          const result = await api.runStatelessPrompt({
            agentId: api.getDefaultAgentId(),
            cwd: vaultRoot,
            promptText,
            imageBase64,
            imageMimeType,
            fastLowEffort: true,
          });

          const response: ReviewPoolObserveResponse = {
            ok: true,
            feedback:
              result.text.trim() || '已完成回忆核对，请根据自身把握度选择稳固、模糊或忘了。',
          };
          ctx.sendJson(200, response);
          return true;
        }

        // GET /api/plugins/vault-study/roadmaps/:slug/assets/*
        const assetMatch = subPath.match(/^\/roadmaps\/([^/]+)\/assets\/(.+)$/);
        if (assetMatch && method === 'GET') {
          const slug = safeDecode(assetMatch[1]);
          const assetRel = safeDecode(assetMatch[2]);
          const absPath = await vault.resolveTopicAsset(slug, assetRel);
          let data: Buffer;
          try {
            const st = await fs.stat(absPath);
            if (!st.isFile()) {
              throw new PluginHttpError(404, 'Asset not found');
            }
            data = await fs.readFile(absPath);
          } catch (err) {
            if (err instanceof PluginHttpError) throw err;
            throw new PluginHttpError(404, 'Asset not found');
          }
          const ext = path.extname(absPath).toLowerCase();
          const contentType = ASSET_MIME_TYPES[ext] ?? 'application/octet-stream';
          ctx.res.writeHead(200, {
            'Content-Type': contentType,
            'Content-Length': data.length,
            'X-Content-Type-Options': 'nosniff',
            'Cache-Control': 'public, max-age=3600',
          });
          ctx.res.end(data);
          return true;
        }

        // GET /api/plugins/vault-study/roadmaps/:slug
        const roadmapMatch = subPath.match(/^\/roadmaps\/([^/]+)$/);
        if (roadmapMatch && method === 'GET') {
          const slug = safeDecode(roadmapMatch[1]);
          const graph = await vault.getRoadmapGraph(slug);
          void refreshAllowedWriteDirs();
          ctx.sendJson(200, graph);
          return true;
        }

        // Node actions: /api/plugins/vault-study/nodes/:slug/:nodeId/<action>
        const nodeActionMatch = subPath.match(/^\/nodes\/([^/]+)\/([^/]+)\/(.+)$/);
        if (nodeActionMatch) {
          const slug = safeDecode(nodeActionMatch[1]);
          const nodeId = safeDecode(nodeActionMatch[2]);
          const action = nodeActionMatch[3];
          const boardId = makeVaultBoardId(slug, nodeId);

          // POST /api/plugins/vault-study/nodes/:slug/:nodeId/intent
          if (action === 'intent' && method === 'POST') {
            const body = await ctx.readJsonBody<VaultIntentRequest>();
            const intent = body.intent;
            if (!VALID_INTENTS.has(intent)) {
              throw new PluginHttpError(400, `Unsupported intent: ${String(intent)}`);
            }
            if (intent === 'clarify_widget' && !body.widgetId?.trim()) {
              throw new PluginHttpError(400, 'widgetId is required for clarify_widget');
            }
            if (intent === 'pen_idle_observe' && !body.imageBase64) {
              throw new PluginHttpError(400, 'imageBase64 is required for pen_idle_observe');
            }

            const nodeCtx = await vault.getNodeContext(slug, nodeId);
            lastActiveVaultBoardId = boardId;
            let board = await api.loadBoard(boardId);
            const existingSessionId =
              (await vault.getNodeSessionId(nodeCtx.topicDir, nodeId)) ?? board.sessionId ?? null;

            // Skip already-observed sketches during silent pen_idle_observe
            if (intent === 'pen_idle_observe') {
              const sketchId = body.sketchWidgetId ?? 'w-sketch-main';
              const sketchWidget = board.widgets.find(
                (w): w is InkGroupWidget | SketchWidget => w.id === sketchId && isDrawingWidget(w),
              );
              if (
                sketchWidget &&
                typeof body.sketchRevision === 'number' &&
                body.sketchRevision <= (sketchWidget.data.lastObservedRevision ?? 0)
              ) {
                ctx.sendJson(200, {
                  ok: true,
                  turnId: '',
                  sessionId: existingSessionId ?? '',
                  skipped: true,
                  reason: 'already_observed',
                });
                return true;
              }
            }

            const now = new Date().toISOString();
            let clarifiedTitle = '';
            let effectiveClarifyAttempt: number | undefined =
              intent === 'clarify_widget'
                ? Math.max(1, body.clarifyAttempt ?? 1)
                : body.clarifyAttempt;
            let boardMutated = false;

            const nextWidgets = board.widgets.map((w) => {
              if (intent === 'clarify_widget' && body.widgetId && w.id === body.widgetId) {
                if (isCardOrWebWidget(w)) {
                  clarifiedTitle = w.title;
                  effectiveClarifyAttempt = Math.max(
                    body.clarifyAttempt ?? 0,
                    (w.data.clarifyCount ?? 0) + 1,
                  );
                  boardMutated = true;
                  return {
                    ...w,
                    updatedAt: now,
                    data: {
                      ...w.data,
                      masteryStatus: 'confused' as const,
                      clarifyCount: effectiveClarifyAttempt,
                    },
                  };
                }
              }

              if (
                body.quizWidgetId &&
                body.quizAnswers &&
                w.id === body.quizWidgetId &&
                isQuizWidget(w)
              ) {
                boardMutated = true;
                return {
                  ...w,
                  updatedAt: now,
                  data: {
                    ...w.data,
                    status: 'submitted' as const,
                    questions: w.data.questions.map((q) =>
                      body.quizAnswers?.[q.id] !== undefined
                        ? { ...q, userAnswer: body.quizAnswers[q.id] }
                        : q,
                    ),
                  },
                };
              }

              return w;
            });

            if (boardMutated) {
              board = await api.saveBoard(boardId, {
                ...board,
                pluginId: VAULT_PLUGIN_ID,
                slug,
                nodeId,
                cwd: board.cwd || vaultRoot,
                widgets: nextWidgets,
              });
              api.broadcast(boardId, { type: 'board_patch', roomKey: boardId, board });
            }

            const effectiveReq: VaultIntentRequest =
              effectiveClarifyAttempt !== undefined
                ? { ...body, clarifyAttempt: effectiveClarifyAttempt }
                : body;

            const promptText = buildVaultIntentPrompt(
              {
                slug,
                topicTitle: nodeCtx.graph.title,
                node: nodeCtx.node,
                parents: nodeCtx.parents,
                children: nodeCtx.children,
                board,
                noteMarkdown: nodeCtx.noteMarkdown,
              },
              effectiveReq,
            );

            const isSilent = intent === 'pen_idle_observe';
            const skipUserMessage = intent === 'enter_node' || intent === 'pen_idle_observe';

            const defaultUserLabel =
              intent === 'start_test'
                ? '我学会了，开始测试'
                : intent === 'challenge_advanced'
                  ? '挑战进阶测试'
                  : intent === 'generate_widget'
                    ? body.widgetPrompt?.trim() || '帮我生成一个交互实验组件'
                    : intent === 'clarify_widget'
                      ? clarifiedTitle
                        ? `「${clarifiedTitle}」没看懂，请换更简单的方式再讲一遍`
                        : '这张卡片没看懂，请换更简单的方式再讲一遍'
                      : intent === 'review_item'
                        ? '开始主动回忆复习'
                        : body.quizWidgetId
                          ? '已提交测试作答'
                          : body.audioBase64
                            ? '（语音输入）'
                            : '（附图提问）';

            const userDisplayText = skipUserMessage
              ? undefined
              : body.text?.trim() || defaultUserLabel;

            const agentId =
              typeof body.agentId === 'string' && body.agentId.trim()
                ? body.agentId.trim()
                : board.agentId || api.getDefaultAgentId();

            const turnResult = await api.runBoardTurn({
              boardId,
              agentId,
              cwd: vaultRoot,
              sessionId: existingSessionId,
              intent: effectiveReq,
              promptText,
              fastLowEffort: isSilent,
              silent: isSilent,
              skipUserMessage,
              userDisplayText,
              imageBase64: body.imageBase64,
              imageMimeType: body.imageMimeType,
              audioBase64: body.audioBase64,
              audioMimeType: body.audioMimeType,
            });

            if (turnResult.sessionId) {
              if (turnResult.sessionId !== existingSessionId) {
                await vault.setNodeSessionId(nodeCtx.topicDir, nodeId, turnResult.sessionId);
              }
              const latestBoard = await api.loadBoard(boardId);
              if (
                latestBoard.sessionId !== turnResult.sessionId ||
                latestBoard.pluginId !== VAULT_PLUGIN_ID ||
                latestBoard.slug !== slug ||
                latestBoard.nodeId !== nodeId
              ) {
                await api.saveBoard(boardId, {
                  ...latestBoard,
                  pluginId: VAULT_PLUGIN_ID,
                  slug,
                  nodeId,
                  cwd: latestBoard.cwd || vaultRoot,
                  sessionId: turnResult.sessionId,
                });
              }
            }

            ctx.sendJson(200, {
              ok: true,
              turnId: turnResult.turnId,
              sessionId: turnResult.sessionId,
              ...(turnResult.skipped !== undefined ? { skipped: turnResult.skipped } : {}),
              ...(turnResult.reason !== undefined ? { reason: turnResult.reason } : {}),
            });
            return true;
          }

          // POST /api/plugins/vault-study/nodes/:slug/:nodeId/archive/confirm
          if (action === 'archive/confirm' && method === 'POST') {
            const body = await ctx.readJsonBody<ArchiveConfirmRequest>();
            const resp = await vault.confirmArchive(slug, nodeId, body);
            const nodeCtx = await vault.getNodeContext(slug, nodeId);

            const board = await api.loadBoard(boardId);
            const now = new Date().toISOString();
            const noteBody = nodeCtx.noteMarkdown ?? body.noteMarkdown;
            const hasExistingNote = board.widgets.some((w) => isNoteWidget(w));
            let nextWidgets: Widget[];

            if (hasExistingNote) {
              nextWidgets = board.widgets.map((w) => {
                if (!isNoteWidget(w)) return w;
                return {
                  ...w,
                  updatedAt: now,
                  data: {
                    ...w.data,
                    markdown: noteBody,
                    noteRelPath: resp.noteRelPath,
                    updatedAt: now,
                  },
                };
              });
            } else {
              const pos = findNonOverlappingPosition(board.widgets, 552, 480);
              nextWidgets = [
                ...board.widgets,
                createDefaultNoteWidget(now, noteBody, resp.noteRelPath, {
                  x: pos.x,
                  y: pos.y,
                  w: 552,
                  h: 480,
                  z: nextZIndex(board.widgets),
                }),
              ];
            }

            const updatedBoard = await api.saveBoard(boardId, {
              ...board,
              pluginId: VAULT_PLUGIN_ID,
              slug,
              nodeId,
              pendingArchive: null,
              widgets: nextWidgets,
            });

            api.broadcast(boardId, {
              type: 'board_patch',
              roomKey: boardId,
              board: updatedBoard,
            });
            api.broadcast(boardId, {
              type: 'plugin_event',
              pluginId: VAULT_PLUGIN_ID,
              roomKey: boardId,
              eventType: 'archive_committed',
              payload: {
                slug,
                nodeId,
                node: resp.node,
                noteRelPath: resp.noteRelPath,
              } satisfies VaultArchiveCommittedEventPayload,
            });
            api.broadcastAll({
              type: 'plugin_event',
              pluginId: VAULT_PLUGIN_ID,
              roomKey: 'global',
              eventType: 'roadmap_updated',
              payload: { slug } satisfies VaultRoadmapUpdatedEventPayload,
            });

            ctx.sendJson(200, resp);
            return true;
          }

          // POST /api/plugins/vault-study/nodes/:slug/:nodeId/archive/dismiss
          if (action === 'archive/dismiss' && method === 'POST') {
            vault.validateNodeId(nodeId);
            await vault.getTopicDir(slug);
            const board = await api.loadBoard(boardId);
            const updatedBoard = await api.saveBoard(boardId, {
              ...board,
              pluginId: VAULT_PLUGIN_ID,
              slug,
              nodeId,
              pendingArchive: null,
            });
            api.broadcast(boardId, {
              type: 'board_patch',
              roomKey: boardId,
              board: updatedBoard,
            });
            ctx.sendJson(200, { ok: true, board: updatedBoard });
            return true;
          }

          // POST /api/plugins/vault-study/nodes/:slug/:nodeId/override
          if (action === 'override' && method === 'POST') {
            const body = await ctx.readJsonBody<OverrideRequest>();
            const node = await vault.applyNodeOverride(slug, nodeId, body);
            api.broadcastAll({
              type: 'plugin_event',
              pluginId: VAULT_PLUGIN_ID,
              roomKey: 'global',
              eventType: 'roadmap_updated',
              payload: { slug } satisfies VaultRoadmapUpdatedEventPayload,
            });
            ctx.sendJson(200, { ok: true, node });
            return true;
          }
        }

        // GET /api/plugins/vault-study/nodes/:slug/:nodeId (strictly read-only on first visit)
        const nodeMatch = subPath.match(/^\/nodes\/([^/]+)\/([^/]+)$/);
        if (nodeMatch && method === 'GET') {
          const slug = safeDecode(nodeMatch[1]);
          const nodeId = safeDecode(nodeMatch[2]);
          const nodeCtx = await vault.getNodeContext(slug, nodeId);
          const boardId = makeVaultBoardId(slug, nodeId);
          lastActiveVaultBoardId = boardId;

          const persisted = await vault.hasPersistedBoard(nodeCtx.topicDir, nodeId);
          const board = await api.loadBoard(boardId);
          const sessionId =
            (await vault.getNodeSessionId(nodeCtx.topicDir, nodeId)) ?? board.sessionId ?? null;

          const response: NodeWorkspaceResponse = {
            slug,
            boardId,
            topicTitle: nodeCtx.graph.title,
            node: nodeCtx.node,
            parents: nodeCtx.parents,
            children: nodeCtx.children,
            board,
            noteMarkdown: nodeCtx.noteMarkdown,
            sessionId,
            isFirstVisit: !persisted && !sessionId,
          };
          ctx.sendJson(200, response);
          return true;
        }

        ctx.sendError(404, `Vault Study API route not found: ${method} ${pathname}`);
        return true;
      };

      api.registerRouteHandler(async (ctx: PluginRouteContext): Promise<boolean> => {
        try {
          return await handleRouteInner(ctx);
        } catch (err) {
          if (ctx.res.headersSent) {
            ctx.res.end();
            return true;
          }
          if (err instanceof PluginHttpError) {
            ctx.sendError(err.status, err.message);
            return true;
          }
          const message = err instanceof Error ? err.message : String(err);
          const status =
            message.includes('not found') || message.includes('Not found')
              ? 404
              : message.includes('Invalid') ||
                  message.includes('required') ||
                  message.includes('escapes')
                ? 400
                : message.includes('conflict') || message.includes('进行中')
                  ? 409
                  : 500;
          ctx.sendError(status, message);
          return true;
        }
      });
    },

    async deactivate(): Promise<void> {
      cachedAllowedWriteDirs = [];
      lastActiveVaultBoardId = null;
    },
  };
}

export const createPlugin = createVaultStudyServerPlugin;
export default createVaultStudyServerPlugin;

export {
  assertPathInside,
  decodeBase64Png,
  splitNotePreservingScaffold,
  stripFrontmatterAndNav,
  validateVaultRoot,
  VaultService,
  type VaultctlRunner,
  type VaultRootValidationResult,
  type VaultServiceOptions,
} from './vault.js';
export {
  buildReviewObservePrompt,
  buildVaultIntentPrompt,
  buildVaultSystemContextPrompt,
  masteryLevelLabel,
  type NodePromptContext,
} from './prompts.js';
