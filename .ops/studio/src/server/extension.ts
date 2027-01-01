import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  AiChatWidget,
  BoardState,
  InkGroupWidget,
  InteractiveWebWidget,
  SketchWidget,
  Widget,
} from 'open-board/core';
import {
  buildDefaultBoardSystemPrompt,
  createOpenBoardPromptLoader,
  findNonOverlappingPosition,
  type McpToolCallResult,
  type McpToolDefinition,
  type PermissionHookInput,
  type PermissionHookResult,
  type ExtensionRouteContext,
  type OpenBoardExtension,
  type OpenBoardExtensionApi,
} from 'open-board/server';
import type {
  ArchiveConfirmRequest,
  ArchiveProposal,
  NodeWorkspaceResponse,
  NoteSrsMutationRequest,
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
  NODE_ID_RE,
  SLUG_RE,
  isCardWidget,
  isDrawingWidget,
  isInteractiveWebWidget,
  isNoteWidget,
  isQuizWidget,
  nextZIndex,
} from '../shared/vault-helpers.js';
import {
  buildReviewObservePrompt,
  buildVaultIntentPrompt,
  buildVaultSystemContextPrompt,
  createVaultPromptLoader,
} from './prompts.js';
import {
  assertPathInside,
  isPathInsideDir,
  validateVaultRoot,
  VaultService,
} from './vault.js';

const VAULT_PLUGIN_ID = 'vault-study';
const VAULT_BOARD_PREFIX = 'vault:';
const ROUTE_PREFIX = '/api/vault';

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

function parseVaultBoardId(boardId: string): { slug: string; nodeId: string } | null {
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

async function sendAssetFile(ctx: ExtensionRouteContext, absPath: string): Promise<void> {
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
}

function stripDataUrlPrefix(raw: string): { mimeType?: string; base64: string } {
  const match = raw.match(/^data:([^,;]+)(?:;[^,]*)?;base64,([\s\S]+)$/i);
  if (match) {
    return { mimeType: match[1].trim(), base64: match[2].replace(/\s+/g, '') };
  }
  return { base64: raw.replace(/\s+/g, '') };
}

async function readConfiguredDefaultAgentId(dataDir: string): Promise<string | null> {
  try {
    const raw = JSON.parse(await fs.readFile(path.join(dataDir, 'config.json'), 'utf-8')) as {
      settings?: { defaultAgentId?: unknown };
    };
    const id = raw?.settings?.defaultAgentId;
    return typeof id === 'string' && id.trim() ? id.trim() : null;
  } catch {
    return null;
  }
}

function sanitizeWidgetId(raw: unknown, prefix: string): string {
  if (typeof raw === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(raw.trim())) {
    return raw.trim();
  }
  return `${prefix}-${crypto.randomBytes(4).toString('hex')}`;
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

function buildPushQuizDefinition(): McpToolDefinition {
  return {
    name: 'vault_push_quiz',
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

function buildProposeArchiveDefinition(): McpToolDefinition {
  return {
    name: 'vault_propose_archive',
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

export function createVaultStudyExtension(
  vaultRootInput: string,
  options?: { promptsDir?: string },
): OpenBoardExtension {
  let cachedAllowedWriteDirs: string[] = [];
  let lastActiveVaultBoardId: string | null = null;
  const promptedVaultSessions = new Set<string>();

  return {
    id: VAULT_PLUGIN_ID,

    async setup(api: OpenBoardExtensionApi): Promise<void> {
      const validation = await validateVaultRoot(vaultRootInput);
      if (!validation.ok) {
        throw new Error(validation.error);
      }

      const vaultRoot = validation.resolvedPath;
      const vault = new VaultService(vaultRoot);
      const vaultPromptLoader = createVaultPromptLoader({
        dataDir: api.dataDir,
        promptsDir: options?.promptsDir,
      });
      const openBoardPromptLoader = createOpenBoardPromptLoader({
        dataDir: api.dataDir,
      });
      lastActiveVaultBoardId = null;
      promptedVaultSessions.clear();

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
              sessionId = (await vault.getNodeSessionEntry(nodeCtx.topicDir, nodeId))?.sessionId ?? null;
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

      api.registerPromptHook(async ({ board }) => {
        if (!board.boardId.startsWith(VAULT_BOARD_PREFIX)) return null;
        const parsed = parseVaultBoardId(board.boardId);
        if (!parsed) return null;
        lastActiveVaultBoardId = board.boardId;
        try {
          const nodeCtx = await vault.getNodeContext(parsed.slug, parsed.nodeId);
          return buildVaultSystemContextPrompt(
            {
              slug: parsed.slug,
              topicTitle: nodeCtx.graph.title,
              node: nodeCtx.node,
              parents: nodeCtx.parents,
              children: nodeCtx.children,
              board,
              noteMarkdown: nodeCtx.noteMarkdown,
            },
            vaultPromptLoader,
          );
        } catch {
          return null;
        }
      });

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
        definition: buildPushQuizDefinition(),
        handler: handlePushQuiz,
      });
      api.registerMcpTool({
        definition: buildProposeArchiveDefinition(),
        handler: handleProposeArchive,
      });

      const handleRouteInner = async (ctx: ExtensionRouteContext): Promise<boolean> => {
        const { pathname, method, url } = ctx;
        if (pathname !== ROUTE_PREFIX && !pathname.startsWith(`${ROUTE_PREFIX}/`)) {
          return false;
        }
        const subPath = pathname.slice(ROUTE_PREFIX.length) || '/';

        if (subPath === '/home' && method === 'GET') {
          const asOf = url.searchParams.get('date') ?? undefined;
          const home = await vault.getHomeSummary(asOf);
          void refreshAllowedWriteDirs();
          ctx.sendJson(200, home);
          return true;
        }

        if (subPath === '/notes' && method === 'GET') {
          const asOf = url.searchParams.get('date') ?? undefined;
          const list = await vault.listNotes(asOf);
          ctx.sendJson(200, list);
          return true;
        }

        if (subPath === '/notes/content' && method === 'GET') {
          const notePath = url.searchParams.get('path') ?? '';
          const asOf = url.searchParams.get('date') ?? undefined;
          const detail = await vault.getNoteContent(notePath, asOf);
          ctx.sendJson(200, detail);
          return true;
        }

        if (subPath === '/notes/srs' && method === 'POST') {
          const body = await ctx.readJsonBody<NoteSrsMutationRequest>();
          const result = await vault.mutateNoteSrs(body);
          ctx.sendJson(200, result);
          return true;
        }

        const noteAssetMatch = subPath.match(/^\/notes\/assets\/(.+)$/);
        if (noteAssetMatch && method === 'GET') {
          const assetRel = safeDecode(noteAssetMatch[1]);
          const absPath = await vault.resolveNoteAsset(assetRel);
          await sendAssetFile(ctx, absPath);
          return true;
        }

        if (subPath === '/review-pool' && method === 'GET') {
          const asOf = url.searchParams.get('date') ?? undefined;
          const pool = await vault.getReviewPool(asOf);
          ctx.sendJson(200, pool);
          return true;
        }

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

        if (subPath === '/review-pool/observe' && method === 'POST') {
          const body = await ctx.readJsonBody<ReviewPoolObserveRequest>();
          if (!body.target?.trim() || !body.title?.trim()) {
            throw new PluginHttpError(400, 'target and title are required');
          }
          const excerpt = await vault.readNoteExcerptForTarget(body.target.trim());
          const promptText = buildReviewObservePrompt(body, excerpt, vaultPromptLoader);

          let imageBase64: string | undefined;
          let imageMimeType: string | undefined;
          if (body.imageBase64) {
            const decoded = stripDataUrlPrefix(body.imageBase64);
            imageBase64 = decoded.base64;
            imageMimeType = body.imageMimeType ?? decoded.mimeType ?? 'image/png';
          }

          const explicitAgentId =
            typeof body.agentId === 'string' && body.agentId.trim()
              ? body.agentId.trim()
              : undefined;

          const result = await api.runStatelessPrompt({
            agentId: explicitAgentId,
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

        const assetMatch = subPath.match(/^\/roadmaps\/([^/]+)\/assets\/(.+)$/);
        if (assetMatch && method === 'GET') {
          const slug = safeDecode(assetMatch[1]);
          const assetRel = safeDecode(assetMatch[2]);
          const absPath = await vault.resolveTopicAsset(slug, assetRel);
          await sendAssetFile(ctx, absPath);
          return true;
        }

        const roadmapMatch = subPath.match(/^\/roadmaps\/([^/]+)$/);
        if (roadmapMatch && method === 'GET') {
          const slug = safeDecode(roadmapMatch[1]);
          const asOf = url.searchParams.get('date') ?? undefined;
          const graph = await vault.getRoadmapGraph(slug, asOf);
          void refreshAllowedWriteDirs();
          ctx.sendJson(200, graph);
          return true;
        }

        const nodeActionMatch = subPath.match(/^\/nodes\/([^/]+)\/([^/]+)\/(.+)$/);
        if (nodeActionMatch) {
          const slug = safeDecode(nodeActionMatch[1]);
          const nodeId = safeDecode(nodeActionMatch[2]);
          const action = nodeActionMatch[3];
          const boardId = makeVaultBoardId(slug, nodeId);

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
            const sessionEntry = await vault.getNodeSessionEntry(nodeCtx.topicDir, nodeId);
            const explicitAgentId =
              typeof body.agentId === 'string' && body.agentId.trim()
                ? body.agentId.trim()
                : undefined;
            const configuredDefaultAgent = await readConfiguredDefaultAgentId(api.dataDir);
            const previousAgentId = board.agentId || sessionEntry?.agentId || undefined;
            const agentSwitched =
              Boolean(explicitAgentId && previousAgentId && explicitAgentId !== previousAgentId) ||
              Boolean(
                !explicitAgentId &&
                  !board.agentId &&
                  sessionEntry?.agentId &&
                  configuredDefaultAgent &&
                  sessionEntry.agentId !== configuredDefaultAgent,
              );
            const existingSessionId = agentSwitched
              ? null
              : (sessionEntry?.sessionId ?? board.sessionId ?? null);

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
                if (isCardWidget(w) || isInteractiveWebWidget(w)) {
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

            const nodePromptCtx = {
              slug,
              topicTitle: nodeCtx.graph.title,
              node: nodeCtx.node,
              parents: nodeCtx.parents,
              children: nodeCtx.children,
              board,
              noteMarkdown: nodeCtx.noteMarkdown,
            };
            const intentPromptText = buildVaultIntentPrompt(
              nodePromptCtx,
              effectiveReq,
              vaultPromptLoader,
            );

            // For ACP clients without private `systemPromptAppend` (e.g. hermes-acp, claude-code-acp),
            // prepend the Open Board + Vault system primer once per session so MCP tool usage is always known.
            const effectiveAgentKey =
              explicitAgentId ?? board.agentId ?? configuredDefaultAgent ?? 'default';
            const promptSessionKey = `${effectiveAgentKey}:${existingSessionId ?? boardId}`;
            const needsSystemPrimer =
              !promptedVaultSessions.has(promptSessionKey) &&
              (intent !== 'pen_idle_observe' || effectiveAgentKey !== 'agy');
            const promptText = needsSystemPrimer
              ? [
                  buildDefaultBoardSystemPrompt(board, openBoardPromptLoader),
                  buildVaultSystemContextPrompt(nodePromptCtx, vaultPromptLoader),
                  intentPromptText,
                ]
                  .filter((part) => part.trim().length > 0)
                  .join('\n\n')
              : intentPromptText;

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

            // Omit agentId when unset so Open Board dynamically reads fresh `settings.defaultAgentId`
            const agentId = explicitAgentId ?? board.agentId ?? undefined;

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

            promptedVaultSessions.add(promptSessionKey);
            if (turnResult.sessionId) {
              promptedVaultSessions.add(`${effectiveAgentKey}:${turnResult.sessionId}`);
              const latestBoard = await api.loadBoard(boardId);
              const resolvedAgentId =
                explicitAgentId ?? latestBoard.agentId ?? configuredDefaultAgent ?? undefined;
              if (turnResult.sessionId !== existingSessionId || agentSwitched) {
                await vault.setNodeSessionId(
                  nodeCtx.topicDir,
                  nodeId,
                  turnResult.sessionId,
                  resolvedAgentId,
                );
              }
              if (
                latestBoard.sessionId !== turnResult.sessionId ||
                latestBoard.pluginId !== VAULT_PLUGIN_ID ||
                latestBoard.slug !== slug ||
                latestBoard.nodeId !== nodeId ||
                (explicitAgentId && latestBoard.agentId !== explicitAgentId)
              ) {
                await api.saveBoard(boardId, {
                  ...latestBoard,
                  pluginId: VAULT_PLUGIN_ID,
                  slug,
                  nodeId,
                  agentId: explicitAgentId ?? latestBoard.agentId,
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
            (await vault.getNodeSessionEntry(nodeCtx.topicDir, nodeId))?.sessionId ??
            board.sessionId ??
            null;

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

      api.registerRouteHandler(async (ctx: ExtensionRouteContext): Promise<boolean> => {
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

    async teardown(): Promise<void> {
      cachedAllowedWriteDirs = [];
      lastActiveVaultBoardId = null;
      promptedVaultSessions.clear();
    },
  };
}
