import crypto from 'node:crypto';
import type {
  ArchiveProposal,
  BoardState,
  InkGroupWidget,
  InteractiveWebWidget,
  KnowledgeCardVariant,
  KnowledgeCardWidget,
  QuizQuestion,
  QuizWidget,
  SketchWidget,
  Widget,
  WsEvent,
} from '../../shared/types.js';
import {
  findNonOverlappingPosition,
  nextZIndex,
  type SessionRoomBinding,
  type StudioStore,
} from './store.js';

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export const STUDIO_MCP_TOOLS: McpToolDefinition[] = [
  {
    name: 'studio_upsert_knowledge_card',
    description:
      'Create or update a knowledge card, formula summary, comparison table, or red-pen annotation card on the active learning whiteboard.',
    inputSchema: {
      type: 'object',
      properties: {
        widgetId: {
          type: 'string',
          description: 'Optional existing widget ID to update in-place; omit to create a new card.',
        },
        title: { type: 'string', description: 'Short clear Chinese card title.' },
        markdown: {
          type: 'string',
          description: 'Card body in Markdown (supports KaTeX formulas and tables).',
        },
        variant: {
          type: 'string',
          enum: ['concept', 'annotation', 'summary'],
          description: 'concept for core teaching cards, annotation for brief red-pen hints, summary for recaps.',
        },
        anchorWidgetId: {
          type: 'string',
          description: 'Optional widget ID to place this card directly next to (e.g., an ink-group or sketch).',
        },
        replacesWidgetId: {
          type: 'string',
          description:
            'Optional confused widget ID that this card replaces/clarifies. Collapses the old widget and records this card in its supersededByIds.',
        },
        tags: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional short topic tags.',
        },
      },
      required: ['title', 'markdown'],
    },
  },
  {
    name: 'studio_render_interactive_widget',
    description:
      'Render and cache a self-contained single-file HTML/CSS/JS interactive simulator, calculator, or visualization on the whiteboard. No external URLs/CDNs allowed.',
    inputSchema: {
      type: 'object',
      properties: {
        widgetId: {
          type: 'string',
          description: 'Optional existing interactive widget ID to update.',
        },
        title: { type: 'string', description: 'Widget title shown on the whiteboard frame.' },
        html: {
          type: 'string',
          description:
            'Complete standalone HTML document with inline <style> and <script>. Post interaction state via window.parent.postMessage({ type: "studio:telemetry", state }, "*").',
        },
        description: { type: 'string', description: 'Short 1-sentence description of what learners can explore.' },
        replacesWidgetId: {
          type: 'string',
          description:
            'Optional confused widget ID that this interactive demo replaces/clarifies. Collapses the old widget and records this widget in its supersededByIds.',
        },
        width: { type: 'number', description: 'Optional preferred width in px (default 560).' },
        height: { type: 'number', description: 'Optional preferred height in px (default 440).' },
      },
      required: ['title', 'html'],
    },
  },
  {
    name: 'studio_push_quiz',
    description:
      'Place or update an interactive mastery test card (基础知识 / 进阶) on the whiteboard. Learners can draw directly anywhere on the infinite background whiteboard without needing a separate sketch box.',
    inputSchema: {
      type: 'object',
      properties: {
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
          description: 'Optional legacy flag; learners can already draw anywhere directly on the background whiteboard.',
        },
      },
      required: ['questions'],
    },
  },
  {
    name: 'studio_open_sketch_pad',
    description:
      'Focus an existing hand-drawn ink-group or sketch on the whiteboard. Note: learners can already draw directly anywhere on the infinite background whiteboard with Apple Pencil or the palette pen — no separate sketch box is needed unless explicitly requested.',
    inputSchema: {
      type: 'object',
      properties: {
        widgetId: { type: 'string', description: 'Optional specific ink-group or sketch widget ID to focus.' },
        title: { type: 'string', description: 'Optional title if explicitly creating a boxed sketch pad.' },
        background: { type: 'string', enum: ['paper', 'grid', 'blank'] },
        createNew: { type: 'boolean', description: 'Set true ONLY if explicitly asked to create a boxed sketch pad.' },
      },
    },
  },
  {
    name: 'studio_propose_archive',
    description:
      'Submit a mastery archive proposal ONLY AFTER verifying genuine learner answers. Prompts user to review & confirm saving the note, sketches, and lighting up the roadmap node.',
    inputSchema: {
      type: 'object',
      properties: {
        recommendedLevel: {
          type: 'integer',
          enum: [1, 2, 3],
          description: 'Recommended mastery level: 1=了解, 2=基础知识, 3=进阶.',
        },
        summary: { type: 'string', description: 'One-sentence summary of test performance & key takeaway.' },
        noteMarkdown: {
          type: 'string',
          description: 'Clean structured Markdown note body (without YAML frontmatter or nav block).',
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
  },
  {
    name: 'studio_get_board_state',
    description:
      'Inspect the current whiteboard widgets, positions, quiz answers, and interactive widget telemetry without huge raw stroke arrays.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
];

export interface McpServerDeps {
  store: StudioStore;
  broadcastToRoom: (roomKey: string, event: WsEvent) => void;
  resolveFallbackRoom?: () => SessionRoomBinding | undefined;
}

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
  _meta?: Record<string, unknown>;
}

function sanitizeWidgetId(raw: unknown, prefix: string): string {
  if (typeof raw === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(raw.trim())) {
    return raw.trim();
  }
  return `${prefix}-${crypto.randomBytes(4).toString('hex')}`;
}

function extractConversationId(msg: JsonRpcRequest): string | undefined {
  const paramsMeta = (msg.params?._meta ?? {}) as Record<string, unknown>;
  const rootMeta = (msg._meta ?? {}) as Record<string, unknown>;
  const candidates = [
    paramsMeta['antigravity.google/conversation_id'],
    paramsMeta.conversation_id,
    paramsMeta.sessionId,
    rootMeta['antigravity.google/conversation_id'],
    rootMeta.conversation_id,
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim().length > 0) return c.trim();
  }
  return undefined;
}

function markWidgetSuperseded(
  widgets: Widget[],
  replacesWidgetId: string | undefined,
  replacementId: string,
  now: string
): number | undefined {
  if (!replacesWidgetId) return undefined;
  const target = widgets.find((w) => w.id === replacesWidgetId);
  if (!target) return undefined;
  target.collapsed = true;
  target.updatedAt = now;
  if (target.type === 'knowledge-card' || target.type === 'interactive-web') {
    const prev = target.data.supersededByIds ?? [];
    if (!prev.includes(replacementId)) {
      target.data.supersededByIds = [...prev, replacementId];
    }
    return Math.max(1, target.data.clarifyCount ?? 1);
  }
  return 1;
}

function compactBoardSummary(board: BoardState): Record<string, unknown> {
  return {
    slug: board.slug,
    nodeId: board.nodeId,
    revision: board.revision,
    hasPendingArchive: Boolean(board.pendingArchive),
    widgets: board.widgets.map((w) => {
      const base = {
        id: w.id,
        type: w.type,
        title: w.title,
        layout: w.layout,
        collapsed: Boolean(w.collapsed),
      };
      switch (w.type) {
        case 'sketch':
          return {
            ...base,
            strokeCount: w.data.strokes.length,
            revision: w.data.revision,
            background: w.data.background ?? 'paper',
          };
        case 'ink-group':
          return {
            ...base,
            strokeCount: w.data.strokes.length,
            revision: w.data.revision,
            label: w.data.label ?? null,
          };
        case 'knowledge-card':
          return {
            ...base,
            variant: w.data.variant,
            anchorWidgetId: w.data.anchorWidgetId,
            masteryStatus: w.data.masteryStatus ?? null,
            clarifyCount: w.data.clarifyCount ?? 0,
            replacesWidgetId: w.data.replacesWidgetId ?? null,
            supersededByIds: w.data.supersededByIds ?? [],
            markdownPreview: w.data.markdown.slice(0, 280),
          };
        case 'interactive-web':
          return {
            ...base,
            htmlUrl: w.data.htmlUrl,
            version: w.data.version,
            masteryStatus: w.data.masteryStatus ?? null,
            clarifyCount: w.data.clarifyCount ?? 0,
            replacesWidgetId: w.data.replacesWidgetId ?? null,
            supersededByIds: w.data.supersededByIds ?? [],
            telemetry: w.data.telemetry ?? null,
            telemetryUpdatedAt: w.data.telemetryUpdatedAt ?? null,
          };
        case 'quiz':
          return {
            ...base,
            targetLevel: w.data.targetLevel,
            status: w.data.status,
            linkedSketchWidgetId: w.data.linkedSketchWidgetId,
            questions: w.data.questions.map((q) => ({
              id: q.id,
              type: q.type,
              prompt: q.prompt,
              userAnswer: q.userAnswer ?? null,
            })),
          };
        case 'ai-chat':
          return {
            ...base,
            messageCount: w.data.messages.length,
            observeEnabled: w.data.observeEnabled,
            observeState: w.data.observeState,
          };
        case 'note':
          return {
            ...base,
            noteRelPath: w.data.noteRelPath ?? null,
            markdownLength: w.data.markdown.length,
          };
      }
    }),
  };
}

export class StudioMcpServer {
  private readonly store: StudioStore;
  private readonly broadcastToRoom: (roomKey: string, event: WsEvent) => void;
  private readonly resolveFallbackRoom?: () => SessionRoomBinding | undefined;

  constructor(deps: McpServerDeps) {
    this.store = deps.store;
    this.broadcastToRoom = deps.broadcastToRoom;
    this.resolveFallbackRoom = deps.resolveFallbackRoom;
  }

  async handleJsonRpc(msg: JsonRpcRequest): Promise<{ status: number; body?: Record<string, unknown> }> {
    const method = msg.method;
    const reqId = msg.id;

    // Notifications (no id) -> 202 Accepted
    if (reqId === undefined || reqId === null) {
      return { status: 202 };
    }

    if (method === 'initialize') {
      const protocolVersion =
        typeof msg.params?.protocolVersion === 'string'
          ? msg.params.protocolVersion
          : '2025-03-26';
      return {
        status: 200,
        body: {
          jsonrpc: '2.0',
          id: reqId,
          result: {
            protocolVersion,
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: 'vault-study-studio', version: '1.0.0' },
          },
        },
      };
    }

    if (method === 'ping') {
      return {
        status: 200,
        body: { jsonrpc: '2.0', id: reqId, result: {} },
      };
    }

    if (method === 'server/discover') {
      return {
        status: 200,
        body: {
          jsonrpc: '2.0',
          id: reqId,
          result: {
            serverInfo: { name: 'vault-study-studio', version: '1.0.0' },
            capabilities: { tools: { listChanged: false } },
            tools: STUDIO_MCP_TOOLS,
          },
        },
      };
    }

    if (method === 'tools/list') {
      return {
        status: 200,
        body: {
          jsonrpc: '2.0',
          id: reqId,
          result: { tools: STUDIO_MCP_TOOLS },
        },
      };
    }

    if (method === 'tools/call') {
      const params = msg.params ?? {};
      const toolName = String(params.name ?? '');
      const args = ((params.arguments ?? {}) as Record<string, unknown>) || {};
      const convId = extractConversationId(msg);

      let binding: SessionRoomBinding | undefined;
      if (convId) {
        binding = this.store.lookupRoomBySessionId(convId);
      }
      if (!binding) {
        binding = this.resolveFallbackRoom?.();
      }

      if (!binding) {
        return {
          status: 200,
          body: {
            jsonrpc: '2.0',
            id: reqId,
            result: {
              isError: true,
              content: [
                {
                  type: 'text',
                  text: JSON.stringify({
                    ok: false,
                    error: `No active Studio node room bound to conversation_id=${convId ?? 'missing'}`,
                  }),
                },
              ],
            },
          },
        };
      }

      try {
        const toolResult = await this.executeTool(toolName, args, binding);
        return {
          status: 200,
          body: {
            jsonrpc: '2.0',
            id: reqId,
            result: {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify(toolResult, null, 2),
                },
              ],
            },
          },
        };
      } catch (err) {
        return {
          status: 200,
          body: {
            jsonrpc: '2.0',
            id: reqId,
            result: {
              isError: true,
              content: [
                {
                  type: 'text',
                  text: JSON.stringify({
                    ok: false,
                    error: err instanceof Error ? err.message : String(err),
                  }),
                },
              ],
            },
          },
        };
      }
    }

    return {
      status: 200,
      body: {
        jsonrpc: '2.0',
        id: reqId,
        error: { code: -32601, message: `Method not found: ${String(method)}` },
      },
    };
  }

  private async executeTool(
    toolName: string,
    args: Record<string, unknown>,
    binding: SessionRoomBinding
  ): Promise<Record<string, unknown>> {
    const { slug, nodeId, roomKey, topicDir } = binding;
    const now = new Date().toISOString();

    switch (toolName) {
      case 'studio_upsert_knowledge_card': {
        const title = String(args.title ?? '').trim();
        const markdown = String(args.markdown ?? '').trim();
        if (!title || !markdown) {
          throw new Error('title and markdown are required');
        }
        const rawVariant = String(args.variant ?? 'concept');
        const variant: KnowledgeCardVariant =
          rawVariant === 'annotation' || rawVariant === 'summary' ? rawVariant : 'concept';
        const anchorWidgetId =
          typeof args.anchorWidgetId === 'string' && args.anchorWidgetId.trim()
            ? args.anchorWidgetId.trim()
            : undefined;
        const replacesWidgetId =
          typeof args.replacesWidgetId === 'string' && args.replacesWidgetId.trim()
            ? args.replacesWidgetId.trim()
            : undefined;
        const tags = Array.isArray(args.tags)
          ? args.tags.map((t) => String(t).trim()).filter(Boolean)
          : undefined;

        let targetId = '';
        const board = await this.store.mutateBoard(slug, nodeId, topicDir, (b) => {
          const existing =
            typeof args.widgetId === 'string'
              ? b.widgets.find(
                  (w): w is KnowledgeCardWidget =>
                    w.id === args.widgetId && w.type === 'knowledge-card'
                )
              : undefined;

          if (existing) {
            targetId = existing.id;
            const inheritedClarifyCount = markWidgetSuperseded(
              b.widgets,
              replacesWidgetId,
              targetId,
              now
            );
            existing.title = title;
            existing.updatedAt = now;
            existing.collapsed = false;
            existing.layout.z = nextZIndex(b.widgets);
            existing.data = {
              ...existing.data,
              variant,
              markdown,
              anchorWidgetId: anchorWidgetId ?? existing.data.anchorWidgetId,
              tags: tags ?? existing.data.tags,
              replacesWidgetId: replacesWidgetId ?? existing.data.replacesWidgetId,
              ...(inheritedClarifyCount !== undefined
                ? { clarifyCount: Math.max(existing.data.clarifyCount ?? 0, inheritedClarifyCount) }
                : {}),
              masteryStatus:
                variant === 'annotation'
                  ? undefined
                  : replacesWidgetId
                    ? 'unread'
                    : existing.data.masteryStatus ?? 'unread',
            };
            return;
          }

          targetId = sanitizeWidgetId(args.widgetId, variant === 'annotation' ? 'w-note-red' : 'w-card');
          const inheritedClarifyCount = markWidgetSuperseded(
            b.widgets,
            replacesWidgetId,
            targetId,
            now
          );
          const width = variant === 'annotation' ? 320 : 440;
          const height = variant === 'annotation' ? 224 : 360;
          const pos = findNonOverlappingPosition(
            b.widgets,
            width,
            height,
            replacesWidgetId ?? anchorWidgetId,
            Boolean(replacesWidgetId)
          );
          const widget: KnowledgeCardWidget = {
            id: targetId,
            type: 'knowledge-card',
            title,
            layout: { x: pos.x, y: pos.y, w: width, h: height, z: nextZIndex(b.widgets) },
            createdAt: now,
            updatedAt: now,
            createdBy: 'ai',
            data: {
              variant,
              markdown,
              anchorWidgetId,
              tags,
              ...(variant !== 'annotation' ? { masteryStatus: 'unread' as const } : {}),
              ...(replacesWidgetId ? { replacesWidgetId } : {}),
              ...(inheritedClarifyCount !== undefined
                ? { clarifyCount: inheritedClarifyCount }
                : {}),
            },
          };
          b.widgets.push(widget);
        });

        this.broadcastToRoom(roomKey, {
          type: 'board_patch',
          roomKey,
          board,
          focusWidgetId: targetId,
          highlightWidgetId: targetId,
        });
        return {
          ok: true,
          widgetId: targetId,
          variant,
          replacesWidgetId: replacesWidgetId ?? null,
          revision: board.revision,
        };
      }

      case 'studio_render_interactive_widget': {
        const title = String(args.title ?? '').trim();
        const html = String(args.html ?? '').trim();
        if (!title || !html) {
          throw new Error('title and html are required');
        }
        const description =
          typeof args.description === 'string' ? args.description.trim() : undefined;
        const replacesWidgetId =
          typeof args.replacesWidgetId === 'string' && args.replacesWidgetId.trim()
            ? args.replacesWidgetId.trim()
            : undefined;
        const reqWidth =
          typeof args.width === 'number' && Number.isFinite(args.width)
            ? Math.min(960, Math.max(320, Math.round(args.width / 8) * 8))
            : 560;
        const reqHeight =
          typeof args.height === 'number' && Number.isFinite(args.height)
            ? Math.min(800, Math.max(240, Math.round(args.height / 8) * 8))
            : 440;

        const widgetId = sanitizeWidgetId(args.widgetId, 'w-lab');
        await this.store.saveWidgetHtml(topicDir, nodeId, widgetId, html);
        const htmlUrl = `/api/nodes/${encodeURIComponent(slug)}/${encodeURIComponent(nodeId)}/widgets/${encodeURIComponent(widgetId)}/html`;

        const board = await this.store.mutateBoard(slug, nodeId, topicDir, (b) => {
          const inheritedClarifyCount = markWidgetSuperseded(
            b.widgets,
            replacesWidgetId,
            widgetId,
            now
          );
          const existing = b.widgets.find(
            (w): w is InteractiveWebWidget => w.id === widgetId && w.type === 'interactive-web'
          );
          if (existing) {
            existing.title = title;
            existing.updatedAt = now;
            existing.collapsed = false;
            existing.layout.z = nextZIndex(b.widgets);
            existing.data = {
              ...existing.data,
              htmlUrl,
              description: description ?? existing.data.description,
              version: existing.data.version + 1,
              replacesWidgetId: replacesWidgetId ?? existing.data.replacesWidgetId,
              ...(inheritedClarifyCount !== undefined
                ? { clarifyCount: Math.max(existing.data.clarifyCount ?? 0, inheritedClarifyCount) }
                : {}),
              masteryStatus: replacesWidgetId
                ? 'unread'
                : existing.data.masteryStatus ?? 'unread',
            };
            return;
          }

          const pos = findNonOverlappingPosition(
            b.widgets,
            reqWidth,
            reqHeight,
            replacesWidgetId,
            Boolean(replacesWidgetId)
          );
          const widget: InteractiveWebWidget = {
            id: widgetId,
            type: 'interactive-web',
            title,
            layout: { x: pos.x, y: pos.y, w: reqWidth, h: reqHeight, z: nextZIndex(b.widgets) },
            createdAt: now,
            updatedAt: now,
            createdBy: 'ai',
            data: {
              htmlUrl,
              description,
              version: 1,
              masteryStatus: 'unread',
              ...(replacesWidgetId ? { replacesWidgetId } : {}),
              ...(inheritedClarifyCount !== undefined
                ? { clarifyCount: inheritedClarifyCount }
                : {}),
            },
          };
          b.widgets.push(widget);
        });

        this.broadcastToRoom(roomKey, {
          type: 'board_patch',
          roomKey,
          board,
          focusWidgetId: widgetId,
          highlightWidgetId: widgetId,
        });
        return {
          ok: true,
          widgetId,
          htmlUrl,
          replacesWidgetId: replacesWidgetId ?? null,
          revision: board.revision,
        };
      }

      case 'studio_push_quiz': {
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
            id:
              typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : `q${idx + 1}`,
            type,
            prompt: String(obj.prompt ?? '').trim(),
            options: Array.isArray(obj.options)
              ? obj.options.map((o) => String(o))
              : undefined,
            hint: typeof obj.hint === 'string' ? obj.hint : undefined,
          };
        });

        let quizId = '';
        let linkedSketchId: string | undefined;

        const board = await this.store.mutateBoard(slug, nodeId, topicDir, (b) => {
          if (openSketchPad) {
            const existingDrawing = b.widgets.find(
              (w): w is InkGroupWidget | SketchWidget =>
                !w.collapsed && (w.type === 'ink-group' || w.type === 'sketch')
            );
            if (existingDrawing) {
              linkedSketchId = existingDrawing.id;
            }
          }

          const existing =
            typeof args.widgetId === 'string'
              ? b.widgets.find((w): w is QuizWidget => w.id === args.widgetId && w.type === 'quiz')
              : undefined;

          if (existing) {
            existing.title = title;
            existing.updatedAt = now;
            existing.layout.z = nextZIndex(b.widgets);
            existing.data = {
              targetLevel,
              instructions,
              questions,
              status: 'pending',
              linkedSketchWidgetId: linkedSketchId,
            };
            quizId = existing.id;
            return;
          }

          const pos = findNonOverlappingPosition(b.widgets, 480, 480, linkedSketchId);
          quizId = sanitizeWidgetId(args.widgetId, 'w-quiz');
          const quiz: QuizWidget = {
            id: quizId,
            type: 'quiz',
            title,
            layout: { x: pos.x, y: pos.y, w: 480, h: 480, z: nextZIndex(b.widgets) },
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
          b.widgets.push(quiz);
        });

        this.broadcastToRoom(roomKey, {
          type: 'board_patch',
          roomKey,
          board,
          focusWidgetId: quizId,
          highlightWidgetId: quizId,
        });
        return {
          ok: true,
          widgetId: quizId,
          linkedSketchWidgetId: linkedSketchId ?? null,
          questionCount: questions.length,
          revision: board.revision,
        };
      }

      case 'studio_open_sketch_pad': {
        const title =
          typeof args.title === 'string' && args.title.trim() ? args.title.trim() : '演草白板';
        const rawBg = String(args.background ?? 'paper');
        const background: 'paper' | 'grid' | 'blank' =
          rawBg === 'grid' || rawBg === 'blank' ? rawBg : 'paper';
        const createNew = Boolean(args.createNew);

        let targetId: string | null = null;
        const board = await this.store.mutateBoard(slug, nodeId, topicDir, (b) => {
          let drawing: InkGroupWidget | SketchWidget | undefined;
          if (!createNew) {
            if (typeof args.widgetId === 'string') {
              drawing = b.widgets.find(
                (w): w is InkGroupWidget | SketchWidget =>
                  w.id === args.widgetId && (w.type === 'ink-group' || w.type === 'sketch')
              );
            }
            if (!drawing) {
              drawing = b.widgets.find(
                (w): w is InkGroupWidget | SketchWidget =>
                  !w.collapsed && (w.type === 'ink-group' || w.type === 'sketch')
              );
            }
          }

          if (drawing) {
            drawing.layout.z = nextZIndex(b.widgets);
            drawing.layout.minimized = false;
            drawing.updatedAt = now;
            targetId = drawing.id;
            return;
          }

          if (!createNew) {
            // V1.1: Learners draw directly anywhere on the infinite background whiteboard
            return;
          }

          const pos = findNonOverlappingPosition(b.widgets, 560, 520);
          targetId = sanitizeWidgetId(args.widgetId, 'w-sketch');
          const created: SketchWidget = {
            id: targetId,
            type: 'sketch',
            title,
            layout: { x: pos.x, y: pos.y, w: 560, h: 520, z: nextZIndex(b.widgets) },
            createdAt: now,
            updatedAt: now,
            createdBy: 'ai',
            data: { strokes: [], revision: 0, background, lastObservedRevision: 0 },
          };
          b.widgets.push(created);
        });

        if (targetId) {
          this.broadcastToRoom(roomKey, {
            type: 'board_patch',
            roomKey,
            board,
            focusWidgetId: targetId,
            highlightWidgetId: targetId,
          });
        }
        return {
          ok: true,
          widgetId: targetId,
          backgroundFreehandAvailable: true,
          message: targetId
            ? '已对焦手绘组件。'
            : '学习者可直接用 Apple Pencil 或画笔在白板任意空白处书写，系统会自动聚类为手绘组件。',
          revision: board.revision,
        };
      }

      case 'studio_propose_archive': {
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

        const proposal: ArchiveProposal = {
          id: `arch_${crypto.randomBytes(6).toString('hex')}`,
          slug,
          nodeId,
          recommendedLevel,
          summary,
          noteMarkdown,
          sketchWidgetIds,
          rationale,
          createdAt: now,
        };

        const board = await this.store.mutateBoard(slug, nodeId, topicDir, (b) => {
          b.pendingArchive = proposal;
          // Mark any active quiz as graded when proposing archive
          for (const w of b.widgets) {
            if (w.type === 'quiz' && w.data.status !== 'graded') {
              w.data.status = 'graded';
              w.data.feedback = summary;
              w.updatedAt = now;
            }
          }
        });

        this.broadcastToRoom(roomKey, { type: 'board_patch', roomKey, board });
        this.broadcastToRoom(roomKey, { type: 'archive_proposal', roomKey, proposal });

        return {
          ok: true,
          proposalId: proposal.id,
          awaitingUserConfirmation: true,
          recommendedLevel,
        };
      }

      case 'studio_get_board_state': {
        const { board } = await this.store.loadBoard(slug, nodeId, topicDir, null, null);
        return { ok: true, board: compactBoardSummary(board) };
      }

      default:
        throw new Error(`Unknown MCP tool: ${toolName}`);
    }
  }
}
