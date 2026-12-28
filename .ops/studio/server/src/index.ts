import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';
import type {
  AiChatWidget,
  ArchiveConfirmRequest,
  BoardState,
  ChatAttachment,
  ChatMessage,
  HealthResponse,
  InkGroupWidget,
  IntentRequest,
  IntentResponse,
  InteractiveWebWidget,
  KnowledgeCardWidget,
  NoteWidget,
  OverrideRequest,
  PermissionRequestEvent,
  PermissionResolveRequest,
  QuizWidget,
  ReviewPoolGradeRequest,
  ReviewPoolObserveRequest,
  ReviewPoolObserveResponse,
  SketchWidget,
  StudioSettings,
  ToolEventSummary,
  UpdateBoardRequest,
  Widget,
  WidgetTelemetryRequest,
  WsClientMessage,
  WsEvent,
} from '../../shared/types.js';
import { AcpManager, type AcpContentBlock, type IAcpManager } from './acp-manager.js';
import { StudioMcpServer } from './mcp-server.js';
import { buildIntentPrompt, buildReviewObservePrompt } from './prompts.js';
import {
  findNonOverlappingPosition,
  nextZIndex,
  RevisionConflictError,
  StudioStore,
  type SessionRoomBinding,
} from './store.js';
import { assertPathInside, stripFrontmatterAndNav, VaultAdapter, type VaultctlRunner } from './vault.js';

export const WIDGET_HTML_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'font-src data:',
  "connect-src 'none'",
  "form-action 'none'",
  "frame-ancestors 'self'",
  "base-uri 'none'",
  "object-src 'none'",
].join('; ');

const MAX_JSON_BODY_BYTES = 25 * 1024 * 1024; // 25 MB for PNG / audio base64
const SERVER_VERSION = '1.0.0';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

export interface CreateStudioServerOptions {
  vaultRoot?: string;
  webDistDir?: string;
  host?: string;
  port?: number;
  agyBin?: string;
  vaultctlRunner?: VaultctlRunner;
  acpManager?: IAcpManager;
}

export interface StudioServerInstance {
  server: http.Server;
  wss: WebSocketServer;
  vault: VaultAdapter;
  store: StudioStore;
  acp: IAcpManager;
  mcp: StudioMcpServer;
  start: () => Promise<{ host: string; port: number; baseUrl: string }>;
  close: () => Promise<void>;
  broadcastToRoom: (roomKey: string, event: WsEvent) => void;
  broadcastAll: (event: WsEvent) => void;
}

function defaultVaultRoot(): string {
  if (process.env.VAULT_ROOT) {
    return path.resolve(process.env.VAULT_ROOT);
  }
  const here = path.dirname(fileURLToPath(import.meta.url));
  // Compiled: .ops/studio/server/dist/server/src -> 6 levels up to vault root
  // Source:   .ops/studio/server/src             -> 4 levels up to vault root
  let cur = here;
  for (let i = 0; i < 8; i += 1) {
    if (fsSync.existsSync(path.join(cur, '.ops', 'bin', 'vaultctl.py'))) {
      return cur;
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return process.cwd();
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendError(res: ServerResponse, status: number, message: string, extra?: Record<string, unknown>): void {
  sendJson(res, status, { ok: false, error: message, ...extra });
}

async function readJsonBody<T = Record<string, unknown>>(req: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer);
    total += buf.length;
    if (total > MAX_JSON_BODY_BYTES) {
      throw new HttpError(413, 'Request body too large');
    }
    chunks.push(buf);
  }
  if (total === 0) return {} as T;
  const raw = Buffer.concat(chunks).toString('utf-8').trim();
  if (!raw) return {} as T;
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new HttpError(400, 'Invalid JSON body');
  }
}

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function stripDataUrlPrefix(raw: string): { mimeType?: string; base64: string } {
  const match = raw.match(/^data:([^,;]+)(?:;[^,]*)?;base64,([\s\S]+)$/i);
  if (match) {
    return { mimeType: match[1].trim(), base64: match[2].replace(/\s+/g, '') };
  }
  return { base64: raw.replace(/\s+/g, '') };
}

const STUDIO_THEME_STYLE = `<style data-studio-bridge="theme">:root,[data-theme="light"]{color-scheme:light;--background:oklch(0.9702 0 0);--foreground:oklch(0.2103 0.0059 285.89);--surface:#ffffff;--surface-secondary:oklch(0.9524 0.0013 286.37);--surface-tertiary:oklch(0.9373 0.0013 286.37);--muted:oklch(0.5517 0.0138 285.94);--border:oklch(90% 0.004 286.32);--separator:oklch(92% 0.004 286.32);--accent:oklch(0.6204 0.195 253.83);--accent-foreground:#fdfdfd;--accent-soft:color-mix(in oklab,var(--accent) 15%,transparent);--success:oklch(0.7329 0.1935 150.81);--warning:oklch(0.7819 0.1585 72.33);--danger:oklch(0.6532 0.2328 25.74);}html.dark,[data-theme="dark"]{color-scheme:dark;--background:oklch(12% 0.005 285.823);--foreground:#fdfdfd;--surface:oklch(0.2103 0.0059 285.89);--surface-secondary:oklch(0.257 0.0037 286.14);--surface-tertiary:oklch(0.2721 0.0024 247.91);--muted:oklch(70.5% 0.015 286.067);--border:oklch(28% 0.006 286.033);--separator:oklch(25% 0.006 286.033);--accent:oklch(0.6204 0.195 253.83);--accent-foreground:#fdfdfd;--accent-soft:color-mix(in oklab,var(--accent) 16%,transparent);--success:oklch(0.7329 0.1935 150.81);--warning:oklch(0.8203 0.1388 76.34);--danger:oklch(0.594 0.1967 24.63);}</style>`;

const STUDIO_ESCAPE_BRIDGE_SCRIPT =
  '<script data-studio-bridge="escape">(function(){if(window.__studioEscBridge)return;window.__studioEscBridge=true;function applyTheme(t){if(t!=="dark"&&t!=="light")return;document.documentElement.classList.toggle("dark",t==="dark");document.documentElement.classList.toggle("light",t==="light");document.documentElement.setAttribute("data-theme",t);}try{var p=new URLSearchParams(window.location.search).get("theme");if(p==="dark"||p==="light")applyTheme(p);}catch(_){}window.addEventListener("message",function(ev){if(ev.data&&ev.data.type==="studio:theme"){applyTheme(ev.data.theme);}});window.addEventListener(\'keydown\',function(e){if(e.key===\'Escape\'||e.keyCode===27){try{window.parent.postMessage({type:\'studio:escape\'},\'*\');}catch(_){}}},true);})();</script>';

export function injectStudioEscapeBridge(html: string): string {
  let out = html;
  if (!out.includes('data-studio-bridge="theme"')) {
    if (/<\/head>/i.test(out)) {
      out = out.replace(/<\/head>/i, (match) => `${STUDIO_THEME_STYLE}${match}`);
    } else if (/<head[^>]*>/i.test(out)) {
      out = out.replace(/<head[^>]*>/i, (match) => `${match}${STUDIO_THEME_STYLE}`);
    } else {
      out = `${STUDIO_THEME_STYLE}\n${out}`;
    }
  }
  if (out.includes('data-studio-bridge="escape"')) {
    return out;
  }
  if (/<\/body>/i.test(out)) {
    return out.replace(/<\/body>/i, (match) => `${STUDIO_ESCAPE_BRIDGE_SCRIPT}${match}`);
  }
  if (/<\/html>/i.test(out)) {
    return out.replace(/<\/html>/i, (match) => `${STUDIO_ESCAPE_BRIDGE_SCRIPT}${match}`);
  }
  return `${out}\n${STUDIO_ESCAPE_BRIDGE_SCRIPT}`;
}

function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    throw new HttpError(400, 'Malformed URI component');
  }
}

function defaultWebDistDir(vaultRoot: string): string {
  if (process.env.STUDIO_WEB_DIST) {
    return path.resolve(process.env.STUDIO_WEB_DIST);
  }
  const underVault = path.join(vaultRoot, '.ops', 'studio', 'web', 'dist');
  if (fsSync.existsSync(path.join(underVault, 'index.html'))) {
    return underVault;
  }
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, '../../../../web/dist'), // compiled: dist/server/src -> studio/web/dist
    path.resolve(here, '../../web/dist'), // source: server/src -> studio/web/dist
  ];
  for (const cand of candidates) {
    if (fsSync.existsSync(path.join(cand, 'index.html'))) {
      return cand;
    }
  }
  return underVault;
}

export function createStudioServer(options: CreateStudioServerOptions = {}): StudioServerInstance {
  const vaultRoot = path.resolve(options.vaultRoot ?? defaultVaultRoot());
  const webDistDir = path.resolve(options.webDistDir ?? defaultWebDistDir(vaultRoot));
  const host = options.host ?? process.env.STUDIO_HOST ?? '127.0.0.1';
  const configuredPort = options.port ?? Number(process.env.STUDIO_PORT || 4450);
  const startedAt = Date.now();

  let actualPort = configuredPort;
  let lastActiveRoom: SessionRoomBinding | undefined;
  let reviewSessionId: string | null = null;

  const vault = new VaultAdapter({
    vaultRoot,
    runVaultctl: options.vaultctlRunner,
  });
  const store = new StudioStore(vaultRoot);

  // WebSocket room subscriptions
  const wsRooms = new Map<WebSocket, Set<string>>();

  const sendWs = (ws: WebSocket, event: WsEvent): void => {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(event));
    }
  };

  const broadcastToRoom = (roomKey: string, event: WsEvent): void => {
    for (const [ws, rooms] of wsRooms.entries()) {
      if (rooms.has(roomKey) || rooms.has('*') || roomKey === 'global') {
        sendWs(ws, event);
      }
    }
  };

  const broadcastAll = (event: WsEvent): void => {
    for (const ws of wsRooms.keys()) {
      sendWs(ws, event);
    }
  };

  const acp: IAcpManager =
    options.acpManager ??
    new AcpManager({
      vaultRoot,
      agyBin: options.agyBin,
      getMcpUrl: () => `http://${host}:${actualPort}/mcp`,
      getAllowedWriteDirs: async () => {
        const dirs: string[] = [];
        const roadmaps = await vault.discoverRoadmaps();
        for (const tdir of roadmaps.values()) {
          dirs.push(path.join(tdir, 'notes'));
          dirs.push(path.join(tdir, '.roadmap', 'studio'));
        }
        return dirs;
      },
      resolveRoomKeyForSession: (sessionId) => store.lookupRoomBySessionId(sessionId)?.roomKey,
      onPermissionRequest: (request: PermissionRequestEvent) => {
        if (request.roomKey === 'global') {
          broadcastAll({ type: 'permission_request', roomKey: request.roomKey, request });
        } else {
          broadcastToRoom(request.roomKey, {
            type: 'permission_request',
            roomKey: request.roomKey,
            request,
          });
        }
      },
      onPermissionResolved: (roomKey, requestId, decision) => {
        const ev: WsEvent = { type: 'permission_resolved', roomKey, requestId, decision };
        if (roomKey === 'global') {
          broadcastAll(ev);
        } else {
          broadcastToRoom(roomKey, ev);
        }
      },
    });

  const mcp = new StudioMcpServer({
    store,
    broadcastToRoom,
    resolveFallbackRoom: () => lastActiveRoom,
  });

  interface RoomTurnState {
    turnId: string;
    silent: boolean;
    sessionId: string | null;
    sketchWidgetId?: string;
    cancelled: boolean;
    donePromise: Promise<void>;
    markDone: () => void;
  }

  function createRoomTurnState(
    turnId: string,
    silent: boolean,
    sketchWidgetId?: string
  ): RoomTurnState {
    let markDone!: () => void;
    const donePromise = new Promise<void>((resolve) => {
      markDone = resolve;
    });
    return {
      turnId,
      silent,
      sessionId: null,
      sketchWidgetId,
      cancelled: false,
      donePromise,
      markDone,
    };
  }

  // Track synchronous room reservations & background turns so concurrent requests never race
  // AND user-initiated intents can cleanly preempt silent background `pen_idle_observe` turns.
  const activeRoomTurns = new Map<string, RoomTurnState>();
  const isRoomBusy = (roomKey: string): boolean =>
    activeRoomTurns.has(roomKey) || acp.isRoomBusy(roomKey);
  const releaseRoomTurn = (roomKey: string, turn: RoomTurnState): void => {
    if (activeRoomTurns.get(roomKey) === turn) {
      activeRoomTurns.delete(roomKey);
    }
    turn.markDone();
  };
  const inFlightTurns = new Set<Promise<void>>();

  async function serveStaticFile(res: ServerResponse, filePath: string): Promise<boolean> {
    try {
      const st = await fs.stat(filePath);
      if (!st.isFile()) return false;
      const ext = path.extname(filePath).toLowerCase();
      const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
      const data = await fs.readFile(filePath);
      res.writeHead(200, {
        'Content-Type': contentType,
        'Content-Length': data.length,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
      });
      res.end(data);
      return true;
    } catch {
      return false;
    }
  }

  async function handleNodeIntent(
    slug: string,
    nodeId: string,
    reqBody: IntentRequest
  ): Promise<IntentResponse> {
    const intent = reqBody.intent;
    const validIntents = new Set([
      'enter_node',
      'chat',
      'start_test',
      'generate_widget',
      'pen_idle_observe',
      'challenge_advanced',
      'review_item',
      'clarify_widget',
    ]);
    if (!validIntents.has(intent)) {
      throw new HttpError(400, `Unsupported intent: ${String(intent)}`);
    }
    if (intent === 'clarify_widget' && !reqBody.widgetId?.trim()) {
      throw new HttpError(400, 'widgetId is required for clarify_widget');
    }

    const roomKey = `${slug}/${nodeId}`;
    const isSilentIntent = intent === 'pen_idle_observe';
    const turnId = isSilentIntent
      ? `obs_${crypto.randomBytes(6).toString('hex')}`
      : `turn_${crypto.randomBytes(6).toString('hex')}`;
    const myTurn = createRoomTurnState(
      turnId,
      isSilentIntent,
      isSilentIntent ? (reqBody.sketchWidgetId ?? 'w-sketch-main') : undefined
    );

    // Synchronously check & reserve roomKey BEFORE the first await to prevent concurrent turn races
    let preemptedTurn: RoomTurnState | undefined;
    const existingTurn = activeRoomTurns.get(roomKey);
    if (isSilentIntent) {
      if (existingTurn || acp.isRoomBusy(roomKey)) {
        return {
          ok: true,
          turnId: '',
          sessionId: '',
          skipped: true,
          reason: 'turn_in_progress',
        };
      }
      activeRoomTurns.set(roomKey, myTurn);
    } else {
      if (existingTurn) {
        if (!existingTurn.silent) {
          throw new HttpError(409, '当前已有进行中的对话，请稍候或先取消上一条请求');
        }
        // Preempt the silent background pen_idle_observe turn so user intents are never blocked by 409!
        existingTurn.cancelled = true;
        preemptedTurn = existingTurn;
        activeRoomTurns.set(roomKey, myTurn);
      } else if (acp.isRoomBusy(roomKey)) {
        throw new HttpError(409, '当前已有进行中的对话，请稍候或先取消上一条请求');
      } else {
        activeRoomTurns.set(roomKey, myTurn);
      }
    }

    let handedOffToTask = false;

    try {
      if (preemptedTurn) {
        broadcastToRoom(roomKey, {
          type: 'observe_status',
          roomKey,
          state: 'idle',
          sketchWidgetId: preemptedTurn.sketchWidgetId,
        });
        broadcastToRoom(roomKey, {
          type: 'ai_turn_end',
          roomKey,
          turnId: preemptedTurn.turnId,
          stopReason: 'preempted',
          silent: true,
        });
        if (preemptedTurn.sessionId) {
          await acp.cancelSession(preemptedTurn.sessionId);
        }
        // Wait briefly for the cancelled silent ACP turn to unwind and restore the teaching model
        let preemptTimer: NodeJS.Timeout | undefined;
        try {
          await Promise.race([
            preemptedTurn.donePromise,
            new Promise<void>((resolve) => {
              preemptTimer = setTimeout(resolve, 2500);
            }),
          ]);
        } finally {
          if (preemptTimer) clearTimeout(preemptTimer);
        }
      }

      const ctx = await vault.getNodeContext(slug, nodeId);
      const { topicDir, graph, node, parents, children, noteMarkdown } = ctx;
      const existingSessionId = await store.getNodeSessionId(topicDir, nodeId);

      // Silent pen-idle observation MUST NEVER interrupt an active teaching turn
      if (intent === 'pen_idle_observe') {
        if (myTurn.cancelled) {
          return {
            ok: true,
            turnId: '',
            sessionId: existingSessionId ?? '',
            skipped: true,
            reason: 'preempted',
          };
        }
        const settings = await store.loadSettings();
        if (!settings.autoObserveOnPenIdle) {
          return {
            ok: true,
            turnId: '',
            sessionId: existingSessionId ?? '',
            skipped: true,
            reason: 'observe_disabled',
          };
        }

        const { board: currentBoard } = await store.loadBoard(
          slug,
          nodeId,
          topicDir,
          noteMarkdown,
          node.noteRelPath
        );
        const isDrawingWidget = (w: Widget): w is InkGroupWidget | SketchWidget =>
          w.type === 'ink-group' || w.type === 'sketch';
        const sketchId = reqBody.sketchWidgetId ?? 'w-sketch-main';
        const sketchWidget = currentBoard.widgets.find(
          (w): w is InkGroupWidget | SketchWidget => w.id === sketchId && isDrawingWidget(w)
        );
        if (
          sketchWidget &&
          typeof reqBody.sketchRevision === 'number' &&
          reqBody.sketchRevision <= (sketchWidget.data.lastObservedRevision ?? 0)
        ) {
          return {
            ok: true,
            turnId: '',
            sessionId: existingSessionId ?? '',
            skipped: true,
            reason: 'already_observed',
          };
        }
        if (!reqBody.imageBase64) {
          throw new HttpError(400, 'imageBase64 is required for pen_idle_observe');
        }

        const sessionId = await acp.ensureSession(existingSessionId);
        myTurn.sessionId = sessionId;
        if (myTurn.cancelled) {
          return {
            ok: true,
            turnId: '',
            sessionId,
            skipped: true,
            reason: 'preempted',
          };
        }
        if (sessionId !== existingSessionId) {
          await store.setNodeSessionId(slug, nodeId, topicDir, sessionId);
        } else {
          store.registerSessionRoom(sessionId, { slug, nodeId, roomKey, topicDir });
        }
        lastActiveRoom = { slug, nodeId, roomKey, topicDir };

        const promptText = buildIntentPrompt(
          { slug, topicTitle: graph.title, node, parents, children, board: currentBoard, noteMarkdown },
          reqBody
        );
        const decodedImg = stripDataUrlPrefix(reqBody.imageBase64);
        const blocks: AcpContentBlock[] = [
          { type: 'text', text: promptText },
          {
            type: 'image',
            mimeType: reqBody.imageMimeType ?? decodedImg.mimeType ?? 'image/png',
            data: decodedImg.base64,
          },
        ];

        const beforeAnnotations = currentBoard.widgets.filter(
          (w) => w.type === 'knowledge-card' && w.data.variant === 'annotation'
        ).length;

        broadcastToRoom(roomKey, {
          type: 'observe_status',
          roomKey,
          state: 'watching',
          sketchWidgetId: sketchId,
          revision: reqBody.sketchRevision,
        });
        broadcastToRoom(roomKey, {
          type: 'ai_turn_start',
          roomKey,
          turnId,
          intent,
          silent: true,
        });

        handedOffToTask = true;
        const task = (async () => {
          try {
            const result = await acp.runPrompt({
              sessionId,
              roomKey,
              turnId,
              blocks,
              fastLowEffort: true,
              silent: true,
            });
            if (myTurn.cancelled) return;
            const { board: afterBoard } = await store.loadBoard(
              slug,
              nodeId,
              topicDir,
              noteMarkdown,
              node.noteRelPath
            );
            if (myTurn.cancelled) return;
            const afterAnnotations = afterBoard.widgets.filter(
              (w) => w.type === 'knowledge-card' && w.data.variant === 'annotation'
            ).length;
            const annotated =
              afterAnnotations > beforeAnnotations || result.text.includes('[[ANNOTATED]]');
            const nextState = annotated ? 'annotated' : 'seen';

            const updatedBoard = await store.mutateBoard(slug, nodeId, topicDir, (b) => {
              const sk = b.widgets.find(
                (w): w is InkGroupWidget | SketchWidget =>
                  w.id === sketchId && (w.type === 'ink-group' || w.type === 'sketch')
              );
              if (sk && typeof reqBody.sketchRevision === 'number') {
                sk.data.lastObservedRevision = Math.max(
                  sk.data.lastObservedRevision ?? 0,
                  reqBody.sketchRevision
                );
              }
              const ch = b.widgets.find((w): w is AiChatWidget => w.type === 'ai-chat');
              if (ch) {
                ch.data.observeState = nextState;
              }
            });
            if (myTurn.cancelled) return;

            broadcastToRoom(roomKey, {
              type: 'observe_status',
              roomKey,
              state: nextState,
              sketchWidgetId: sketchId,
              revision: reqBody.sketchRevision,
            });
            broadcastToRoom(roomKey, { type: 'board_patch', roomKey, board: updatedBoard });
            broadcastToRoom(roomKey, {
              type: 'ai_turn_end',
              roomKey,
              turnId,
              stopReason: result.stopReason,
              silent: true,
            });
          } catch (err) {
            if (myTurn.cancelled) return;
            broadcastToRoom(roomKey, {
              type: 'observe_status',
              roomKey,
              state: 'idle',
              sketchWidgetId: sketchId,
              note: err instanceof Error ? err.message : String(err),
            });
            broadcastToRoom(roomKey, {
              type: 'ai_turn_end',
              roomKey,
              turnId,
              silent: true,
              error: err instanceof Error ? err.message : String(err),
            });
          } finally {
            releaseRoomTurn(roomKey, myTurn);
          }
        })();
        inFlightTurns.add(task);
        void task.finally(() => inFlightTurns.delete(task));

        return { ok: true, turnId, sessionId };
      }

      // Interactive teaching / test / widget turn
      const sessionId = await acp.ensureSession(existingSessionId);
      myTurn.sessionId = sessionId;
      if (sessionId !== existingSessionId) {
        await store.setNodeSessionId(slug, nodeId, topicDir, sessionId);
      } else {
        store.registerSessionRoom(sessionId, { slug, nodeId, roomKey, topicDir });
      }
      lastActiveRoom = { slug, nodeId, roomKey, topicDir };

      const assistantMsgId = `msg_ai_${crypto.randomBytes(5).toString('hex')}`;
      const now = new Date().toISOString();

      let clarifiedTitle = '';
      let effectiveClarifyAttempt: number | undefined =
        intent === 'clarify_widget' ? Math.max(1, reqBody.clarifyAttempt ?? 1) : reqBody.clarifyAttempt;
      // Persist user message + quiz submission + clarify state + streaming assistant placeholder
      const boardBefore = await store.mutateBoard(
        slug,
        nodeId,
        topicDir,
        (b) => {
          if (intent === 'clarify_widget' && reqBody.widgetId) {
            const target = b.widgets.find(
              (w): w is KnowledgeCardWidget | InteractiveWebWidget =>
                w.id === reqBody.widgetId &&
                (w.type === 'knowledge-card' || w.type === 'interactive-web')
            );
            if (target) {
              clarifiedTitle = target.title;
              effectiveClarifyAttempt = Math.max(
                reqBody.clarifyAttempt ?? 0,
                (target.data.clarifyCount ?? 0) + 1
              );
              target.data.masteryStatus = 'confused';
              target.data.clarifyCount = effectiveClarifyAttempt;
              target.updatedAt = now;
            }
          }

          if (reqBody.quizWidgetId && reqBody.quizAnswers) {
            const quiz = b.widgets.find(
              (w): w is QuizWidget => w.id === reqBody.quizWidgetId && w.type === 'quiz'
            );
            if (quiz) {
              for (const q of quiz.data.questions) {
                if (reqBody.quizAnswers[q.id] !== undefined) {
                  q.userAnswer = reqBody.quizAnswers[q.id];
                }
              }
              quiz.data.status = 'submitted';
              quiz.updatedAt = now;
            }
          }

          const chat = b.widgets.find((w): w is AiChatWidget => w.type === 'ai-chat');
          if (chat) {
            if (preemptedTurn || chat.data.observeState === 'watching') {
              chat.data.observeState = 'idle';
            }
            const shouldRecordUserMsg =
              intent === 'chat' ||
              intent === 'start_test' ||
              intent === 'challenge_advanced' ||
              intent === 'generate_widget' ||
              intent === 'clarify_widget';

            if (shouldRecordUserMsg) {
              const attachments: ChatAttachment[] = [];
              if (reqBody.imageBase64) {
                attachments.push({
                  kind: 'image',
                  mimeType: reqBody.imageMimeType ?? 'image/png',
                  label: '手绘附图',
                });
              }
              if (reqBody.audioBase64) {
                attachments.push({
                  kind: 'audio',
                  mimeType: reqBody.audioMimeType ?? 'audio/webm',
                  label: '语音消息',
                });
              }

              const defaultUserLabel =
                intent === 'start_test'
                  ? '我学会了，开始测试'
                  : intent === 'challenge_advanced'
                    ? '挑战进阶测试'
                    : intent === 'generate_widget'
                      ? reqBody.widgetPrompt?.trim() || '帮我生成一个交互实验组件'
                      : intent === 'clarify_widget'
                        ? clarifiedTitle
                          ? `「${clarifiedTitle}」没看懂，请换更简单的方式再讲一遍`
                          : '这张卡片没看懂，请换更简单的方式再讲一遍'
                        : reqBody.quizWidgetId
                          ? '已提交测试作答'
                          : reqBody.audioBase64
                            ? '（语音输入）'
                            : '（附图提问）';

              const userMsg: ChatMessage = {
                id: `msg_u_${crypto.randomBytes(5).toString('hex')}`,
                role: 'user',
                text: reqBody.text?.trim() || defaultUserLabel,
                createdAt: now,
                intent,
                attachments: attachments.length > 0 ? attachments : undefined,
              };
              chat.data.messages.push(userMsg);
            }

            chat.data.messages.push({
              id: assistantMsgId,
              role: 'assistant',
              text: '',
              createdAt: now,
              intent,
              streaming: true,
              toolEvents: [],
            });
            chat.data.activeTurnId = turnId;
            chat.updatedAt = now;
          }
        },
        noteMarkdown,
        node.noteRelPath
      );

      broadcastToRoom(roomKey, { type: 'board_patch', roomKey, board: boardBefore });
      broadcastToRoom(roomKey, {
        type: 'ai_turn_start',
        roomKey,
        turnId,
        intent,
        messageId: assistantMsgId,
        silent: false,
      });

      const promptText = buildIntentPrompt(
        { slug, topicTitle: graph.title, node, parents, children, board: boardBefore, noteMarkdown },
        effectiveClarifyAttempt !== undefined
          ? { ...reqBody, clarifyAttempt: effectiveClarifyAttempt }
          : reqBody
      );
      const blocks: AcpContentBlock[] = [{ type: 'text', text: promptText }];

      if (reqBody.imageBase64) {
        const decoded = stripDataUrlPrefix(reqBody.imageBase64);
        blocks.push({
          type: 'image',
          mimeType: reqBody.imageMimeType ?? decoded.mimeType ?? 'image/png',
          data: decoded.base64,
        });
      }
      if (reqBody.audioBase64) {
        const decoded = stripDataUrlPrefix(reqBody.audioBase64);
        blocks.push({
          type: 'audio',
          mimeType: reqBody.audioMimeType ?? decoded.mimeType ?? 'audio/webm',
          data: decoded.base64,
        });
      }

      const toolEvents: ToolEventSummary[] = [];

      handedOffToTask = true;
      const task = (async () => {
        try {
          const result = await acp.runPrompt({
            sessionId,
            roomKey,
            turnId,
            blocks,
            fastLowEffort: false,
            silent: false,
            handlers: {
              onChunk: (delta, fullText) => {
                broadcastToRoom(roomKey, {
                  type: 'ai_chunk',
                  roomKey,
                  turnId,
                  messageId: assistantMsgId,
                  delta,
                  fullText,
                });
              },
              onToolEvent: (tool) => {
                const idx = toolEvents.findIndex((t) => t.id === tool.id);
                if (idx >= 0) toolEvents[idx] = tool;
                else toolEvents.push(tool);
                broadcastToRoom(roomKey, { type: 'ai_tool_event', roomKey, turnId, tool });
              },
            },
          });

          const finalBoard = await store.mutateBoard(slug, nodeId, topicDir, (b) => {
            const chat = b.widgets.find((w): w is AiChatWidget => w.type === 'ai-chat');
            if (!chat) return;
            const msg = chat.data.messages.find((m) => m.id === assistantMsgId);
            if (msg) {
              msg.text = result.text.trim() || '已在白板上为你更新了内容。';
              msg.streaming = false;
              msg.toolEvents = toolEvents.length > 0 ? toolEvents : undefined;
            }
            chat.data.activeTurnId = null;
            chat.updatedAt = new Date().toISOString();
          });

          broadcastToRoom(roomKey, { type: 'board_patch', roomKey, board: finalBoard });
          broadcastToRoom(roomKey, {
            type: 'ai_turn_end',
            roomKey,
            turnId,
            messageId: assistantMsgId,
            stopReason: result.stopReason,
            silent: false,
          });
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : String(err);
          const errBoard = await store.mutateBoard(slug, nodeId, topicDir, (b) => {
            const chat = b.widgets.find((w): w is AiChatWidget => w.type === 'ai-chat');
            if (!chat) return;
            const msg = chat.data.messages.find((m) => m.id === assistantMsgId);
            if (msg) {
              msg.text = msg.text ? `${msg.text}\n\n（连接中断：${errMsg}）` : `请求未能完成：${errMsg}`;
              msg.streaming = false;
            }
            chat.data.activeTurnId = null;
            chat.updatedAt = new Date().toISOString();
          });

          broadcastToRoom(roomKey, { type: 'board_patch', roomKey, board: errBoard });
          broadcastToRoom(roomKey, {
            type: 'ai_turn_end',
            roomKey,
            turnId,
            messageId: assistantMsgId,
            error: errMsg,
            silent: false,
          });
        } finally {
          releaseRoomTurn(roomKey, myTurn);
        }
      })();
      inFlightTurns.add(task);
      void task.finally(() => inFlightTurns.delete(task));

      return { ok: true, turnId, sessionId };
    } finally {
      if (!handedOffToTask) {
        releaseRoomTurn(roomKey, myTurn);
      }
    }
  }

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);
    const pathname = url.pathname;
    const method = (req.method ?? 'GET').toUpperCase();

    // CORS headers for local Vite dev server
    res.setHeader('Access-Control-Allow-Origin', req.headers.origin ?? '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, Mcp-Session-Id');
    if (method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    // -----------------------------------------------------------------------
    // Embedded Streamable HTTP MCP Server (/mcp)
    // -----------------------------------------------------------------------
    if (pathname === '/mcp') {
      if (method === 'GET') {
        res.writeHead(405);
        res.end();
        return;
      }
      if (method === 'DELETE') {
        res.writeHead(200);
        res.end();
        return;
      }
      if (method === 'POST') {
        const body = await readJsonBody(req);
        const result = await mcp.handleJsonRpc(body);
        if (result.status === 202 || !result.body) {
          res.writeHead(202);
          res.end();
          return;
        }
        sendJson(res, result.status, result.body);
        return;
      }
      res.writeHead(405);
      res.end();
      return;
    }

    // -----------------------------------------------------------------------
    // REST API
    // -----------------------------------------------------------------------
    if (pathname === '/api/health' && method === 'GET') {
      const payload: HealthResponse = {
        ok: true,
        version: SERVER_VERSION,
        vaultRoot,
        port: actualPort,
        acpConnected: acp.isConnected(),
        webDistAvailable: fsSync.existsSync(path.join(webDistDir, 'index.html')),
        uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
      };
      sendJson(res, 200, payload);
      return;
    }

    if (pathname === '/api/home' && method === 'GET') {
      const asOf = url.searchParams.get('date') ?? undefined;
      const home = await vault.getHomeSummary(asOf);
      sendJson(res, 200, home);
      return;
    }

    // GET / PUT /api/settings
    if (pathname === '/api/settings') {
      if (method === 'GET') {
        const settings = await store.loadSettings();
        sendJson(res, 200, settings);
        return;
      }
      if (method === 'PUT') {
        const body = await readJsonBody<Partial<StudioSettings>>(req);
        const updated = await store.saveSettings(body);
        sendJson(res, 200, updated);
        return;
      }
    }

    // GET /api/review-pool
    if (pathname === '/api/review-pool' && method === 'GET') {
      const asOf = url.searchParams.get('date') ?? undefined;
      const pool = await vault.getReviewPool(asOf);
      sendJson(res, 200, pool);
      return;
    }

    // POST /api/review-pool/grade
    if (pathname === '/api/review-pool/grade' && method === 'POST') {
      const body = await readJsonBody<ReviewPoolGradeRequest>(req);
      const graded = await vault.gradeReviewItem(body);
      if (body.target?.includes('/') && !body.target.endsWith('.md')) {
        const slug = body.target.split('/', 1)[0];
        broadcastAll({ type: 'roadmap_updated', slug });
      }
      sendJson(res, 200, graded);
      return;
    }

    // POST /api/review-pool/observe
    if (pathname === '/api/review-pool/observe' && method === 'POST') {
      const body = await readJsonBody<ReviewPoolObserveRequest>(req);
      if (!body.target || !body.title) {
        throw new HttpError(400, 'target and title are required');
      }
      if (isRoomBusy('review')) {
        throw new HttpError(409, '正在核对上一条回忆，请稍候');
      }
      const reviewTurn = createRoomTurnState(`rev_${crypto.randomBytes(6).toString('hex')}`, false);
      activeRoomTurns.set('review', reviewTurn);
      try {
        // Best-effort note excerpt lookup for reference checking
        let excerpt: string | undefined;
        if (body.target.includes('/') && !body.target.endsWith('.md')) {
          const [slug, nodeId] = body.target.split('/', 2);
          try {
            const ctx = await vault.getNodeContext(slug, nodeId);
            excerpt = ctx.noteMarkdown ? ctx.noteMarkdown.slice(0, 1600) : undefined;
          } catch {
            // ignore
          }
        } else {
          try {
            const abs = assertPathInside(vaultRoot, path.resolve(vaultRoot, body.target));
            const raw = await fs.readFile(abs, 'utf-8');
            excerpt = stripFrontmatterAndNav(raw).slice(0, 1600);
          } catch {
            // ignore
          }
        }

        const sid = await acp.ensureSession(reviewSessionId);
        reviewSessionId = sid;
        const promptText = buildReviewObservePrompt(body, excerpt);
        const blocks: AcpContentBlock[] = [{ type: 'text', text: promptText }];
        if (body.imageBase64) {
          const decoded = stripDataUrlPrefix(body.imageBase64);
          blocks.push({
            type: 'image',
            mimeType: body.imageMimeType ?? decoded.mimeType ?? 'image/png',
            data: decoded.base64,
          });
        }

        const result = await acp.runPrompt({
          sessionId: sid,
          roomKey: 'review',
          turnId: `rev_${crypto.randomBytes(6).toString('hex')}`,
          blocks,
          fastLowEffort: true,
          silent: false,
        });

        const response: ReviewPoolObserveResponse = {
          ok: true,
          feedback: result.text.trim() || '已完成回忆核对，请根据自身把握度选择稳固、模糊或忘了。',
        };
        sendJson(res, 200, response);
      } finally {
        releaseRoomTurn('review', reviewTurn);
      }
      return;
    }

    // POST /api/permissions/:requestId
    const permMatch = pathname.match(/^\/api\/permissions\/([^/]+)$/);
    if (permMatch && method === 'POST') {
      const requestId = safeDecode(permMatch[1]);
      const body = await readJsonBody<PermissionResolveRequest>(req);
      if (!['allow_once', 'allow_always', 'reject'].includes(body.decision)) {
        throw new HttpError(400, 'decision must be allow_once, allow_always, or reject');
      }
      const ok = acp.resolvePermission(requestId, body);
      if (!ok) {
        throw new HttpError(404, 'Permission request not found or already resolved');
      }
      sendJson(res, 200, { ok: true, requestId, decision: body.decision });
      return;
    }

    // GET /api/roadmaps/:slug/assets/*
    const assetMatch = pathname.match(/^\/api\/roadmaps\/([^/]+)\/assets\/(.+)$/);
    if (assetMatch && method === 'GET') {
      const slug = safeDecode(assetMatch[1]);
      const assetRel = safeDecode(assetMatch[2]);
      const absPath = await vault.resolveTopicAsset(slug, assetRel);
      const served = await serveStaticFile(res, absPath);
      if (!served) {
        throw new HttpError(404, 'Asset not found');
      }
      return;
    }

    // GET /api/roadmaps/:slug
    const roadmapMatch = pathname.match(/^\/api\/roadmaps\/([^/]+)$/);
    if (roadmapMatch && method === 'GET') {
      const slug = safeDecode(roadmapMatch[1]);
      const graph = await vault.getRoadmapGraph(slug);
      sendJson(res, 200, graph);
      return;
    }

    // GET /api/nodes/:slug/:nodeId/widgets/:widgetId/html  (STRICT CSP!)
    const widgetHtmlMatch = pathname.match(
      /^\/api\/nodes\/([^/]+)\/([^/]+)\/widgets\/([^/]+)\/html$/
    );
    if (widgetHtmlMatch && method === 'GET') {
      const slug = safeDecode(widgetHtmlMatch[1]);
      const nodeId = safeDecode(widgetHtmlMatch[2]);
      const widgetId = safeDecode(widgetHtmlMatch[3]);
      vault.validateNodeId(nodeId);
      const topicDir = await vault.getTopicDir(slug);
      const rawHtml = await store.readWidgetHtml(topicDir, nodeId, widgetId);
      if (rawHtml === null) {
        throw new HttpError(404, 'Interactive widget HTML not found');
      }
      const html = injectStudioEscapeBridge(rawHtml);
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': Buffer.byteLength(html),
        'Content-Security-Policy': WIDGET_HTML_CSP,
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'Cache-Control': 'no-store',
      });
      res.end(html);
      return;
    }

    // Node action endpoints: /api/nodes/:slug/:nodeId/<action>
    const nodeActionMatch = pathname.match(/^\/api\/nodes\/([^/]+)\/([^/]+)\/(.+)$/);
    if (nodeActionMatch) {
      const slug = safeDecode(nodeActionMatch[1]);
      const nodeId = safeDecode(nodeActionMatch[2]);
      const action = nodeActionMatch[3];

      if (action === 'intent' && method === 'POST') {
        const body = await readJsonBody<IntentRequest>(req);
        const resp = await handleNodeIntent(slug, nodeId, body);
        sendJson(res, 200, resp);
        return;
      }

      if (action === 'cancel' && method === 'POST') {
        vault.validateNodeId(nodeId);
        const topicDir = await vault.getTopicDir(slug);
        const sid = await store.getNodeSessionId(topicDir, nodeId);
        if (sid) {
          await acp.cancelSession(sid);
        }
        sendJson(res, 200, { ok: true });
        return;
      }

      if (action === 'archive/confirm' && method === 'POST') {
        const body = await readJsonBody<ArchiveConfirmRequest>(req);
        const resp = await vault.confirmArchive(slug, nodeId, body);
        const ctx = await vault.getNodeContext(slug, nodeId);
        const roomKey = `${slug}/${nodeId}`;

        // Clear pending archive & update/insert note widget on board
        const updatedBoard = await store.mutateBoard(
          slug,
          nodeId,
          ctx.topicDir,
          (b) => {
            b.pendingArchive = null;
            const now = new Date().toISOString();
            const existingNote = b.widgets.find((w): w is NoteWidget => w.type === 'note');
            if (existingNote) {
              existingNote.data.markdown = ctx.noteMarkdown ?? body.noteMarkdown;
              existingNote.data.noteRelPath = resp.noteRelPath;
              existingNote.data.updatedAt = now;
              existingNote.updatedAt = now;
            } else {
              const pos = findNonOverlappingPosition(b.widgets, 552, 480);
              b.widgets.push({
                id: 'w-note-main',
                type: 'note',
                title: '节点笔记',
                layout: { x: pos.x, y: pos.y, w: 552, h: 480, z: nextZIndex(b.widgets) },
                createdAt: now,
                updatedAt: now,
                createdBy: 'system',
                data: {
                  noteRelPath: resp.noteRelPath,
                  markdown: ctx.noteMarkdown ?? body.noteMarkdown,
                  updatedAt: now,
                },
              });
            }
          },
          ctx.noteMarkdown,
          resp.noteRelPath
        );

        broadcastToRoom(roomKey, { type: 'board_patch', roomKey, board: updatedBoard });
        broadcastToRoom(roomKey, {
          type: 'archive_committed',
          roomKey,
          slug,
          nodeId,
          node: resp.node,
          noteRelPath: resp.noteRelPath,
        });
        broadcastAll({ type: 'roadmap_updated', slug });
        sendJson(res, 200, resp);
        return;
      }

      if (action === 'archive/dismiss' && method === 'POST') {
        vault.validateNodeId(nodeId);
        const topicDir = await vault.getTopicDir(slug);
        const roomKey = `${slug}/${nodeId}`;
        const board = await store.mutateBoard(slug, nodeId, topicDir, (b) => {
          b.pendingArchive = null;
        });
        broadcastToRoom(roomKey, { type: 'board_patch', roomKey, board });
        sendJson(res, 200, { ok: true, board });
        return;
      }

      if (action === 'override' && method === 'POST') {
        const body = await readJsonBody<OverrideRequest>(req);
        const node = await vault.applyNodeOverride(slug, nodeId, body);
        broadcastAll({ type: 'roadmap_updated', slug });
        sendJson(res, 200, { ok: true, node });
        return;
      }

      if (action === 'widget-telemetry' && method === 'POST') {
        vault.validateNodeId(nodeId);
        const topicDir = await vault.getTopicDir(slug);
        const body = await readJsonBody<WidgetTelemetryRequest>(req);
        if (!body.widgetId || typeof body.state !== 'object' || body.state === null) {
          throw new HttpError(400, 'widgetId and state object are required');
        }
        const board = await store.mutateBoard(slug, nodeId, topicDir, (b) => {
          const widget = b.widgets.find(
            (w): w is InteractiveWebWidget =>
              w.id === body.widgetId && w.type === 'interactive-web'
          );
          if (widget) {
            widget.data.telemetry = body.state;
            widget.data.telemetryUpdatedAt = new Date().toISOString();
            widget.updatedAt = new Date().toISOString();
          }
        });
        sendJson(res, 200, { ok: true, board });
        return;
      }
    }

    // GET / PUT /api/nodes/:slug/:nodeId
    const nodeMatch = pathname.match(/^\/api\/nodes\/([^/]+)\/([^/]+)$/);
    if (nodeMatch) {
      const slug = safeDecode(nodeMatch[1]);
      const nodeId = safeDecode(nodeMatch[2]);

      if (method === 'GET') {
        const ctx = await vault.getNodeContext(slug, nodeId);
        const { board, persisted } = await store.loadBoard(
          slug,
          nodeId,
          ctx.topicDir,
          ctx.noteMarkdown,
          ctx.node.noteRelPath
        );
        const sessionId = await store.getNodeSessionId(ctx.topicDir, nodeId);
        if (sessionId) {
          store.registerSessionRoom(sessionId, {
            slug,
            nodeId,
            roomKey: `${slug}/${nodeId}`,
            topicDir: ctx.topicDir,
          });
        }
        sendJson(res, 200, {
          slug,
          topicTitle: ctx.graph.title,
          node: ctx.node,
          parents: ctx.parents,
          children: ctx.children,
          board,
          noteMarkdown: ctx.noteMarkdown,
          sessionId,
          isFirstVisit: !persisted && !sessionId,
        });
        return;
      }

      if (method === 'PUT') {
        const ctx = await vault.getNodeContext(slug, nodeId);
        const body = await readJsonBody<UpdateBoardRequest>(req);
        let board: BoardState;
        try {
          board = await store.saveBoard(
            slug,
            nodeId,
            ctx.topicDir,
            {
              expectedRevision: body.expectedRevision,
              viewport: body.viewport,
              widgets: body.widgets,
            },
            ctx.noteMarkdown,
            ctx.node.noteRelPath
          );
        } catch (err) {
          if (err instanceof RevisionConflictError) {
            sendError(res, 409, err.message, { board: err.currentBoard });
            return;
          }
          throw err;
        }
        const roomKey = `${slug}/${nodeId}`;
        broadcastToRoom(roomKey, { type: 'board_patch', roomKey, board });
        sendJson(res, 200, { ok: true, board });
        return;
      }
    }

    if (pathname.startsWith('/api/')) {
      sendError(res, 404, `API route not found: ${method} ${pathname}`);
      return;
    }

    // -----------------------------------------------------------------------
    // Static Frontend SPA Serving (../web/dist)
    // -----------------------------------------------------------------------
    if (method === 'GET' && fsSync.existsSync(webDistDir)) {
      const cleanRel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      try {
        const candidate = assertPathInside(webDistDir, path.resolve(webDistDir, cleanRel));
        if (await serveStaticFile(res, candidate)) return;
      } catch {
        // path traversal rejected -> fall through
      }

      // SPA history fallback for client-side routes without file extension
      if (!path.extname(pathname)) {
        const indexFile = path.join(webDistDir, 'index.html');
        if (await serveStaticFile(res, indexFile)) return;
      }
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Vault Study Studio backend is running. Build web/dist to serve the UI.');
  }

  const server = http.createServer((req, res) => {
    void handleRequest(req, res).catch((err) => {
      if (res.headersSent) {
        res.end();
        return;
      }
      if (err instanceof HttpError) {
        sendError(res, err.status, err.message);
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      const status =
        message.includes('not found') || message.includes('Not found')
          ? 404
          : message.includes('Invalid') || message.includes('required') || message.includes('escapes')
            ? 400
            : 500;
      sendError(res, status, message);
    });
  });

  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);
    if (url.pathname !== '/ws') {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  });

  wss.on('connection', (ws) => {
    const subscribed = new Set<string>();
    wsRooms.set(ws, subscribed);
    sendWs(ws, { type: 'connected', serverTime: new Date().toISOString() });

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString('utf-8')) as WsClientMessage;
        if (msg.type === 'subscribe' && typeof msg.roomKey === 'string') {
          subscribed.add(msg.roomKey);
          // Re-send any pending permission requests for this room
          for (const perm of acp.getPendingPermissions()) {
            if (perm.roomKey === msg.roomKey || perm.roomKey === 'global') {
              sendWs(ws, { type: 'permission_request', roomKey: perm.roomKey, request: perm });
            }
          }
        } else if (msg.type === 'unsubscribe' && typeof msg.roomKey === 'string') {
          subscribed.delete(msg.roomKey);
        } else if (msg.type === 'ping') {
          sendWs(ws, { type: 'pong', serverTime: new Date().toISOString() });
        }
      } catch {
        sendWs(ws, { type: 'error', message: 'Invalid WebSocket JSON payload' });
      }
    });

    ws.on('close', () => {
      wsRooms.delete(ws);
    });
    ws.on('error', () => {
      wsRooms.delete(ws);
    });
  });

  return {
    server,
    wss,
    vault,
    store,
    acp,
    mcp,
    broadcastToRoom,
    broadcastAll,
    async start() {
      const roadmaps = await vault.discoverRoadmaps();
      await store.hydrateSessionIndex(roadmaps);
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(configuredPort, host, () => {
          server.removeListener('error', reject);
          resolve();
        });
      });
      const addr = server.address() as AddressInfo;
      actualPort = addr.port;
      return { host, port: actualPort, baseUrl: `http://${host}:${actualPort}` };
    },
    async close() {
      for (const ws of wsRooms.keys()) {
        try {
          ws.close();
        } catch {
          // ignore
        }
      }
      wsRooms.clear();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await acp.shutdown();
    },
  };
}

const isMain =
  Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const studio = createStudioServer();
  studio
    .start()
    .then(({ baseUrl }) => {
      console.log(`[vault-study-studio] listening on ${baseUrl}`);
      console.log(`[vault-study-studio] MCP endpoint: ${baseUrl}/mcp`);
      console.log(`[vault-study-studio] vault root: ${studio.vault.vaultRoot}`);
    })
    .catch((err) => {
      console.error('[vault-study-studio] failed to start:', err);
      process.exit(1);
    });

  const handleSignal = () => {
    void studio.close().finally(() => process.exit(0));
  };
  process.on('SIGINT', handleSignal);
  process.on('SIGTERM', handleSignal);
}
