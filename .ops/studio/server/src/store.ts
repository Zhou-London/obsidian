import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  AiChatWidget,
  ArchiveProposal,
  BoardState,
  BoardViewport,
  ChatMessage,
  FontFamilyPreference,
  FontSizePreference,
  NoteWidget,
  StudioSettings,
  ThemePreference,
  Widget,
} from '../../shared/types.js';
import { assertPathInside } from './vault.js';

export const DEFAULT_STUDIO_SETTINGS: StudioSettings = {
  autoObserveOnPenIdle: true,
  penIdleDelayMs: 3000,
  penOnly: false,
  theme: 'system',
  fontSize: 'md',
  fontFamily: 'noto-sans',
};

export function normalizeStudioSettings(
  raw: Partial<StudioSettings> | null | undefined,
  base: StudioSettings = DEFAULT_STUDIO_SETTINGS
): StudioSettings {
  const src = raw && typeof raw === 'object' ? raw : {};
  const autoObserveOnPenIdle =
    typeof src.autoObserveOnPenIdle === 'boolean'
      ? src.autoObserveOnPenIdle
      : base.autoObserveOnPenIdle;
  const penOnly = typeof src.penOnly === 'boolean' ? src.penOnly : base.penOnly;
  const rawDelay = Number(src.penIdleDelayMs);
  const penIdleDelayMs =
    src.penIdleDelayMs !== undefined && Number.isFinite(rawDelay)
      ? Math.min(30_000, Math.max(1_000, Math.round(rawDelay)))
      : base.penIdleDelayMs;
  const rawTheme = src.theme;
  const theme: ThemePreference =
    rawTheme === 'light' || rawTheme === 'dark' || rawTheme === 'system' ? rawTheme : base.theme;
  const rawFontSize = src.fontSize;
  const fontSize: FontSizePreference =
    rawFontSize === 'sm' || rawFontSize === 'md' || rawFontSize === 'lg' || rawFontSize === 'xl'
      ? rawFontSize
      : base.fontSize;
  const rawFontFamily = src.fontFamily;
  const fontFamily: FontFamilyPreference =
    rawFontFamily === 'noto-sans' || rawFontFamily === 'system' || rawFontFamily === 'wenkai'
      ? rawFontFamily
      : base.fontFamily;
  return { autoObserveOnPenIdle, penIdleDelayMs, penOnly, theme, fontSize, fontFamily };
}

const SAFE_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const GRID_STEP = 8;
const PLACEMENT_MARGIN = 24;

export class RevisionConflictError extends Error {
  readonly currentBoard: BoardState;

  constructor(currentBoard: BoardState) {
    super(`Board revision conflict: server is at revision ${currentBoard.revision}`);
    this.name = 'RevisionConflictError';
    this.currentBoard = currentBoard;
  }
}

export interface SessionRecord {
  sessionId: string;
  updatedAt: string;
}

interface SessionsFile {
  version: 1;
  nodes: Record<string, SessionRecord>;
}

export interface SessionRoomBinding {
  slug: string;
  nodeId: string;
  roomKey: string;
  topicDir: string;
}

function snap8(v: number): number {
  return Math.round(v / GRID_STEP) * GRID_STEP;
}

function rectsOverlap(
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number },
  margin = PLACEMENT_MARGIN
): boolean {
  return !(
    a.x + a.w + margin <= b.x ||
    b.x + b.w + margin <= a.x ||
    a.y + a.h + margin <= b.y ||
    b.y + b.h + margin <= a.y
  );
}

/**
 * Smart non-overlapping placement algorithm snapped to 8px grid.
 * If anchorWidgetId is provided, tries positions directly adjacent to that anchor first.
 */
export function findNonOverlappingPosition(
  widgets: Widget[],
  w: number,
  h: number,
  anchorWidgetId?: string,
  preferExactAnchor = false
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
    // Allow anchoring against a collapsed/replaced widget so replacements land cleanly in its slot
    const anchorWidget = widgets.find((item) => item.id === anchorWidgetId);
    if (anchorWidget) {
      const anchor = anchorWidget.layout;
      const adjacentCandidates: Array<{ x: number; y: number }> = [];
      if (preferExactAnchor) {
        adjacentCandidates.push({ x: snap8(anchor.x), y: snap8(anchor.y) });
      }
      adjacentCandidates.push(
        { x: snap8(anchor.x + anchor.w + PLACEMENT_MARGIN), y: snap8(anchor.y) },
        { x: snap8(anchor.x), y: snap8(anchor.y + anchor.h + PLACEMENT_MARGIN) },
        { x: snap8(anchor.x - width - PLACEMENT_MARGIN), y: snap8(anchor.y) },
        { x: snap8(anchor.x), y: snap8(anchor.y - height - PLACEMENT_MARGIN) },
        {
          x: snap8(anchor.x + anchor.w + PLACEMENT_MARGIN),
          y: snap8(anchor.y + anchor.h - height),
        }
      );
      for (const pos of adjacentCandidates) {
        if (fits(pos.x, pos.y)) return pos;
      }
    }
  }

  // Scan compact 2D study grid to the right of AI chat (x = 448..1120 -> 2 clean columns, then wrap vertically)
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

  // Fallback: place cleanly below the lowest existing widget
  const maxBottom = activeBoxes.reduce((acc, b) => Math.max(acc, b.y + b.h), 24);
  return { x: startX, y: snap8(maxBottom + PLACEMENT_MARGIN) };
}

export function nextZIndex(widgets: Widget[]): number {
  return widgets.reduce((max, w) => Math.max(max, w.layout.z ?? 0), 0) + 1;
}

export function createDefaultBoard(
  slug: string,
  nodeId: string,
  noteMarkdown: string | null,
  noteRelPath: string | null
): BoardState {
  const now = new Date().toISOString();

  const aiChat: AiChatWidget = {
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

  // V1.1: Start clean without a boxed sketch widget — users draw directly anywhere on the infinite background board
  const widgets: Widget[] = [aiChat];

  if (noteMarkdown && noteMarkdown.trim().length > 0) {
    const noteWidget: NoteWidget = {
      id: 'w-note-main',
      type: 'note',
      title: '节点笔记',
      layout: { x: 448, y: 24, w: 552, h: 520, z: 2 },
      createdAt: now,
      updatedAt: now,
      createdBy: 'system',
      data: {
        noteRelPath: noteRelPath ?? undefined,
        markdown: noteMarkdown,
        updatedAt: now,
      },
    };
    widgets.push(noteWidget);
  }

  return {
    version: 1,
    slug,
    nodeId,
    revision: 0,
    updatedAt: now,
    viewport: { x: 0, y: 0, zoom: 1 },
    widgets,
    pendingArchive: null,
  };
}

async function atomicWriteJson(filePath: string, payload: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  await fs.writeFile(tmp, `${JSON.stringify(payload, null, 2)}\n`, 'utf-8');
  await fs.rename(tmp, filePath);
}

async function atomicWriteText(filePath: string, text: string): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  await fs.writeFile(tmp, text, 'utf-8');
  await fs.rename(tmp, filePath);
}

export class StudioStore {
  private readonly vaultRoot: string | null;
  private readonly locks = new Map<string, Promise<unknown>>();
  private readonly sessionToRoom = new Map<string, SessionRoomBinding>();

  constructor(vaultRoot?: string) {
    this.vaultRoot = vaultRoot ? path.resolve(vaultRoot) : null;
  }

  private settingsPath(): string {
    if (!this.vaultRoot) {
      throw new Error('StudioStore vaultRoot is required for settings persistence');
    }
    const runtimeDir = path.join(this.vaultRoot, '.ops', 'studio', '.runtime');
    return assertPathInside(runtimeDir, path.join(runtimeDir, 'settings.json'));
  }

  async loadSettings(): Promise<StudioSettings> {
    if (!this.vaultRoot) return { ...DEFAULT_STUDIO_SETTINGS };
    try {
      const raw = JSON.parse(await fs.readFile(this.settingsPath(), 'utf-8')) as Partial<StudioSettings>;
      return normalizeStudioSettings(raw);
    } catch {
      return { ...DEFAULT_STUDIO_SETTINGS };
    }
  }

  async saveSettings(patch: Partial<StudioSettings>): Promise<StudioSettings> {
    return this.withLock('studio:settings', async () => {
      const current = await this.loadSettings();
      const next = normalizeStudioSettings(patch, current);
      await atomicWriteJson(this.settingsPath(), next);
      return next;
    });
  }

  private async withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = prev.then(() => next);
    this.locks.set(key, chained);
    try {
      await prev;
      return await fn();
    } finally {
      release();
      if (this.locks.get(key) === chained) {
        this.locks.delete(key);
      }
    }
  }

  private studioRoot(topicDir: string): string {
    return path.join(topicDir, '.roadmap', 'studio');
  }

  private boardPath(topicDir: string, nodeId: string): string {
    if (!SAFE_ID_RE.test(nodeId)) {
      throw new Error(`Invalid nodeId: ${nodeId}`);
    }
    return assertPathInside(
      this.studioRoot(topicDir),
      path.join(this.studioRoot(topicDir), nodeId, 'board.json')
    );
  }

  private widgetHtmlPath(topicDir: string, nodeId: string, widgetId: string): string {
    if (!SAFE_ID_RE.test(nodeId)) {
      throw new Error(`Invalid nodeId: ${nodeId}`);
    }
    if (!SAFE_ID_RE.test(widgetId)) {
      throw new Error(`Invalid widgetId: ${widgetId}`);
    }
    return assertPathInside(
      this.studioRoot(topicDir),
      path.join(this.studioRoot(topicDir), nodeId, 'widgets', `${widgetId}.html`)
    );
  }

  private sessionsPath(topicDir: string): string {
    return assertPathInside(
      this.studioRoot(topicDir),
      path.join(this.studioRoot(topicDir), 'sessions.json')
    );
  }

  /**
   * Read board without creating files on disk if it does not exist yet.
   * Returns `{ board, persisted }` so callers know whether this is a first visit.
   */
  async loadBoard(
    slug: string,
    nodeId: string,
    topicDir: string,
    noteMarkdown: string | null,
    noteRelPath: string | null
  ): Promise<{ board: BoardState; persisted: boolean }> {
    const bpath = this.boardPath(topicDir, nodeId);
    try {
      const raw = await fs.readFile(bpath, 'utf-8');
      const parsed = JSON.parse(raw) as BoardState;
      // Sync existing note widget if the underlying Obsidian note changed
      if (noteMarkdown && noteMarkdown.trim().length > 0) {
        const existingNote = parsed.widgets.find((w): w is NoteWidget => w.type === 'note');
        if (existingNote) {
          existingNote.data.markdown = noteMarkdown;
          existingNote.data.noteRelPath = noteRelPath ?? existingNote.data.noteRelPath;
        }
      }
      return { board: parsed, persisted: true };
    } catch {
      return {
        board: createDefaultBoard(slug, nodeId, noteMarkdown, noteRelPath),
        persisted: false,
      };
    }
  }

  async saveBoard(
    slug: string,
    nodeId: string,
    topicDir: string,
    update: {
      expectedRevision?: number;
      viewport?: BoardViewport;
      widgets?: Widget[];
      pendingArchive?: ArchiveProposal | null;
    },
    noteMarkdown: string | null = null,
    noteRelPath: string | null = null
  ): Promise<BoardState> {
    const lockKey = `board:${slug}/${nodeId}`;
    return this.withLock(lockKey, async () => {
      const { board: current } = await this.loadBoard(
        slug,
        nodeId,
        topicDir,
        noteMarkdown,
        noteRelPath
      );
      if (
        update.expectedRevision !== undefined &&
        update.expectedRevision !== current.revision
      ) {
        throw new RevisionConflictError(current);
      }

      const nextBoard: BoardState = {
        ...current,
        revision: current.revision + 1,
        updatedAt: new Date().toISOString(),
        viewport: update.viewport ?? current.viewport,
        widgets: update.widgets ?? current.widgets,
        pendingArchive:
          update.pendingArchive !== undefined ? update.pendingArchive : current.pendingArchive,
      };

      await atomicWriteJson(this.boardPath(topicDir, nodeId), nextBoard);
      return nextBoard;
    });
  }

  async mutateBoard(
    slug: string,
    nodeId: string,
    topicDir: string,
    mutator: (board: BoardState) => void | Promise<void>,
    noteMarkdown: string | null = null,
    noteRelPath: string | null = null
  ): Promise<BoardState> {
    const lockKey = `board:${slug}/${nodeId}`;
    return this.withLock(lockKey, async () => {
      const { board } = await this.loadBoard(slug, nodeId, topicDir, noteMarkdown, noteRelPath);
      await mutator(board);
      board.revision += 1;
      board.updatedAt = new Date().toISOString();
      await atomicWriteJson(this.boardPath(topicDir, nodeId), board);
      return board;
    });
  }

  async appendChatMessage(
    slug: string,
    nodeId: string,
    topicDir: string,
    message: ChatMessage
  ): Promise<BoardState> {
    return this.mutateBoard(slug, nodeId, topicDir, (board) => {
      const chat = board.widgets.find((w): w is AiChatWidget => w.type === 'ai-chat');
      if (!chat) return;
      const idx = chat.data.messages.findIndex((m) => m.id === message.id);
      if (idx >= 0) {
        chat.data.messages[idx] = message;
      } else {
        chat.data.messages.push(message);
      }
      chat.updatedAt = new Date().toISOString();
    });
  }

  async saveWidgetHtml(
    topicDir: string,
    nodeId: string,
    widgetId: string,
    html: string
  ): Promise<string> {
    const fpath = this.widgetHtmlPath(topicDir, nodeId, widgetId);
    await atomicWriteText(fpath, html);
    return fpath;
  }

  async readWidgetHtml(
    topicDir: string,
    nodeId: string,
    widgetId: string
  ): Promise<string | null> {
    try {
      const fpath = this.widgetHtmlPath(topicDir, nodeId, widgetId);
      return await fs.readFile(fpath, 'utf-8');
    } catch {
      return null;
    }
  }

  async getNodeSessionId(topicDir: string, nodeId: string): Promise<string | null> {
    try {
      const raw = JSON.parse(await fs.readFile(this.sessionsPath(topicDir), 'utf-8')) as SessionsFile;
      return raw.nodes?.[nodeId]?.sessionId ?? null;
    } catch {
      return null;
    }
  }

  async setNodeSessionId(
    slug: string,
    nodeId: string,
    topicDir: string,
    sessionId: string
  ): Promise<void> {
    const lockKey = `sessions:${slug}`;
    await this.withLock(lockKey, async () => {
      const spath = this.sessionsPath(topicDir);
      let file: SessionsFile = { version: 1, nodes: {} };
      try {
        const parsed = JSON.parse(await fs.readFile(spath, 'utf-8')) as SessionsFile;
        if (parsed && typeof parsed.nodes === 'object') {
          file = parsed;
        }
      } catch {
        // create new
      }
      file.nodes[nodeId] = {
        sessionId,
        updatedAt: new Date().toISOString(),
      };
      await atomicWriteJson(spath, file);
    });
    this.registerSessionRoom(sessionId, {
      slug,
      nodeId,
      roomKey: `${slug}/${nodeId}`,
      topicDir,
    });
  }

  registerSessionRoom(sessionId: string, binding: SessionRoomBinding): void {
    this.sessionToRoom.set(sessionId, binding);
  }

  lookupRoomBySessionId(sessionId: string): SessionRoomBinding | undefined {
    return this.sessionToRoom.get(sessionId);
  }

  async hydrateSessionIndex(roadmaps: Map<string, string>): Promise<void> {
    for (const [slug, topicDir] of roadmaps.entries()) {
      try {
        const raw = JSON.parse(
          await fs.readFile(this.sessionsPath(topicDir), 'utf-8')
        ) as SessionsFile;
        for (const [nodeId, rec] of Object.entries(raw.nodes ?? {})) {
          if (rec?.sessionId) {
            this.sessionToRoom.set(rec.sessionId, {
              slug,
              nodeId,
              roomKey: `${slug}/${nodeId}`,
              topicDir,
            });
          }
        }
      } catch {
        // no sessions.json yet for this topic
      }
    }
  }
}
