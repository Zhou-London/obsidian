import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import YAML from 'yaml';
import type {
  ArchiveConfirmRequest,
  ArchiveConfirmResponse,
  ArchiveWriteMode,
  HomeSummaryResponse,
  MasteryLevel,
  NodeDerivedState,
  NodeNeighborSummary,
  NoteContentResponse,
  NoteFolderSummary,
  NoteSrsMutationRequest,
  NoteSrsMutationResponse,
  NoteSrsStatus,
  NotesListResponse,
  OverrideRequest,
  ReviewPoolGradeRequest,
  ReviewPoolGradeResponse,
  ReviewPoolItem,
  ReviewPoolResponse,
  RoadmapCardSummary,
  RoadmapEdge,
  RoadmapGraph,
  RoadmapNode,
  RoadmapStage,
  VaultNoteItem,
} from '../shared/types.js';

import {
  NODE_ID_RE,
  SLUG_RE,
  isBlankNoteScaffold,
} from '../shared/vault-helpers.js';

const execFileAsync = promisify(execFile);

const NAV_START = '<!-- learnings:nav:start -->';
const NAV_END = '<!-- learnings:nav:end -->';
const UNSAFE_FILENAME_RE = /[\\/:*?"<>|\n\r]+/g;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export type VaultctlRunner = (args: string[]) => Promise<{ stdout: string; stderr: string }>;

export interface VaultServiceOptions {
  vaultRoot: string;
  pythonBin?: string;
  runVaultctl?: VaultctlRunner;
}

export type VaultRootValidationResult =
  | { ok: true; resolvedPath: string }
  | { ok: false; error: string };

interface RawVaultConfig {
  vault_name?: string;
  roadmaps?: Record<string, { path?: string } | string>;
}

interface RawSrsItem {
  srs_id?: string;
  title?: string;
  priority?: number;
  prompts?: string[];
  stability_days?: number;
  last_reviewed_at?: string;
  next_review_at?: string;
  review_count?: number;
  paused?: boolean;
}

interface RawSrsStore {
  items?: Record<string, RawSrsItem>;
}

const NOTES_DIR_NAME = 'Notes';
const ROOT_FOLDER_LABEL = '未分类';

function buildNoteFoldersSummary(notes: VaultNoteItem[]): NoteFolderSummary[] {
  const byFolder = new Map<string, NoteFolderSummary>();
  for (const note of notes) {
    const existing = byFolder.get(note.folder);
    const isActive = note.srsStatus === 'active' || note.srsStatus === 'due';
    const isDue = note.srsStatus === 'due';
    if (!existing) {
      byFolder.set(note.folder, {
        folder: note.folder,
        label: note.folder || ROOT_FOLDER_LABEL,
        noteCount: 1,
        srsActiveCount: isActive ? 1 : 0,
        srsDueCount: isDue ? 1 : 0,
        latestUpdatedAt: note.updatedAt,
        latestNoteTitle: note.title,
      });
    } else {
      existing.noteCount += 1;
      if (isActive) existing.srsActiveCount += 1;
      if (isDue) existing.srsDueCount += 1;
      if (note.updatedAt > existing.latestUpdatedAt) {
        existing.latestUpdatedAt = note.updatedAt;
        existing.latestNoteTitle = note.title;
      }
    }
  }
  return Array.from(byFolder.values()).sort((a, b) => {
    if (!a.folder && b.folder) return 1;
    if (a.folder && !b.folder) return -1;
    return a.folder.localeCompare(b.folder, 'zh-Hans-CN', { numeric: true });
  });
}

interface RawTodayOutput {
  as_of: string;
  global_srs: {
    daily_review_cap: number;
    total_active_items: number;
    review_due_total: number;
    deferred_reviews_count: number;
    today_reviews: Array<{
      kind: 'roadmap' | 'note' | string;
      target: string;
      source: string;
      title: string;
      note_rel: string | null;
      retention: number | null;
      next_review_at: string | null;
      prompts?: string[];
    }>;
    forecast_30d?: Array<{
      date: string;
      count: number;
    }>;
  };
  roadmaps: Array<{
    topic: string;
    title: string;
    path: string;
    target_level: number;
    target_met: number;
    total_active: number;
    ready_count: number;
    review_due: number;
    remaining_hours: number;
    recommended_next: Array<{
      id: string;
      code: string;
      title: string;
      est_hours: number;
      on_critical_path: boolean;
      downstream_count: number;
    }>;
  }>;
}

interface RawRoadmapYaml {
  topic: string;
  title?: string;
  goal?: string;
  target_level?: number;
  stages?: Array<{ id: string; code?: string; title: string }>;
  nodes?: Array<{
    id: string;
    code: string;
    stage: string;
    title: string;
    est_hours?: number;
    summary?: string;
    exit_criteria?: Record<string | number, string>;
    level?: number;
    status_override?: 'waived' | 'pruned' | null;
    override_reason?: string | null;
    waived_level?: number | null;
    evidence?: string | null;
    note?: string | null;
    stability_days?: number | null;
    last_reviewed_at?: string | null;
    next_review_at?: string | null;
    review_count?: number;
  }>;
  edges?: Array<{
    from: string;
    to: string;
    type?: 'hard' | 'soft';
    min_level?: number;
    reason?: string;
  }>;
}

interface RawStateJson {
  topic: string;
  title: string;
  goal: string;
  metrics: {
    as_of: string;
    target_level: number;
    total_active_nodes: number;
    total_pruned_nodes: number;
    target_met_nodes: number;
    ready_count: number;
    locked_count: number;
    review_due_total: number;
    waived_count: number;
    total_est_hours: number;
    remaining_hours_to_target: number;
  };
  stages: Array<{
    id: string;
    code: string;
    title: string;
    total: number;
    started: number;
    target_met: number;
    ready: number;
    review_due: number;
    est_hours_total: number;
  }>;
  critical_path: Array<{ id: string; code: string; title: string }>;
  recommended_next: Array<{ id: string }>;
  nodes: Record<
    string,
    {
      id: string;
      code: string;
      title: string;
      stage: string;
      level: number;
      effective_level: number;
      derived_state: NodeDerivedState;
      review_due: boolean;
      retention: number | null;
      stability_days: number | null;
      next_review_at: string | null;
      last_reviewed_at: string | null;
      review_count: number;
      est_hours: number;
      remaining_hours_to_target: number;
      downstream_count: number;
      on_critical_path: boolean;
      unmet_prereqs: Array<{ id: string; code: string; need: number; have: number }>;
      soft_parents: string[];
      exit_criteria?: Record<string | number, string>;
      summary?: string;
    }
  >;
}

interface SessionsFile {
  version: 1;
  nodes: Record<string, { sessionId: string; agentId?: string; updatedAt: string }>;
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function localTodayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function parseIsoUtcMs(iso: string): number | null {
  if (!ISO_DATE_RE.test(iso)) return null;
  const [y, m, d] = iso.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

function computeRetention(
  stabilityDays: number | null | undefined,
  lastReviewedAt: string | null | undefined,
  asOfIso: string,
): number | null {
  if (!stabilityDays || stabilityDays <= 0 || !lastReviewedAt) return null;
  const asOfMs = parseIsoUtcMs(asOfIso);
  const lastMs = parseIsoUtcMs(lastReviewedAt);
  if (asOfMs === null || lastMs === null) return null;
  const days = Math.max(0, Math.round((asOfMs - lastMs) / 86_400_000));
  return Math.round(Math.exp(-days / stabilityDays) * 10_000) / 10_000;
}

function clampLevel(v: unknown): MasteryLevel {
  const n = Number(v);
  if (n <= 0 || Number.isNaN(n)) return 0;
  if (n === 1) return 1;
  if (n === 2) return 2;
  return 3;
}

function safeFilename(title: string): string {
  return title.replace(UNSAFE_FILENAME_RE, '').trim().replace(/\s+/g, '-');
}

function toPosixPath(p: string): string {
  return p.split(path.sep).join('/');
}

async function fileExists(p: string): Promise<boolean> {
  try {
    const st = await fs.stat(p);
    return st.isFile();
  } catch {
    return false;
  }
}

async function dirExists(p: string): Promise<boolean> {
  try {
    const st = await fs.stat(p);
    return st.isDirectory();
  } catch {
    return false;
  }
}

function expandHomePath(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === '~') return os.homedir();
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.join(os.homedir(), trimmed.slice(2));
  }
  return trimmed;
}

export async function validateVaultRoot(vaultRoot: string): Promise<VaultRootValidationResult> {
  if (typeof vaultRoot !== 'string' || vaultRoot.trim().length === 0) {
    return { ok: false, error: '请填写 Obsidian Vault 目录路径' };
  }

  const resolvedPath = path.resolve(expandHomePath(vaultRoot));

  if (!(await dirExists(resolvedPath))) {
    return { ok: false, error: `目录不存在或无法访问：${resolvedPath}` };
  }

  if (!(await dirExists(path.join(resolvedPath, '.obsidian')))) {
    return { ok: false, error: '该目录缺少 .obsidian 文件夹，不是有效的 Obsidian Vault' };
  }

  if (!(await fileExists(path.join(resolvedPath, '.ops', 'config.yaml')))) {
    return { ok: false, error: '该目录缺少 .ops/config.yaml，未初始化 Personal Knowledge OS' };
  }

  if (!(await fileExists(path.join(resolvedPath, '.ops', 'bin', 'vaultctl.py')))) {
    return { ok: false, error: '该目录缺少 .ops/bin/vaultctl.py，缺少知识库 CLI 服务' };
  }

  return { ok: true, resolvedPath };
}

function parseFrontmatterData(markdown: string): {
  frontmatter: Record<string, unknown>;
  body: string;
} {
  if (!markdown.startsWith('---\n') && !markdown.startsWith('---\r\n')) {
    return { frontmatter: {}, body: markdown };
  }
  const lines = markdown.split(/\r?\n/);
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i].trim() === '---') {
      const rawFm = lines.slice(1, i).join('\n');
      const body = lines.slice(i + 1).join('\n').trim();
      try {
        const parsed = YAML.parse(rawFm);
        return {
          frontmatter: parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {},
          body,
        };
      } catch {
        return { frontmatter: {}, body };
      }
    }
  }
  return { frontmatter: {}, body: markdown };
}

function extractNoteTitle(filePath: string, frontmatter: Record<string, unknown>, body: string): string {
  if (typeof frontmatter.title === 'string' && frontmatter.title.trim()) {
    return frontmatter.title.trim();
  }
  for (const line of body.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.startsWith('# ')) {
      return trimmed.slice(2).trim();
    }
  }
  return path.basename(filePath, path.extname(filePath));
}

function normalizeFrontmatterTags(raw: unknown): string[] {
  if (!raw) return [];
  if (typeof raw === 'string') {
    return raw
      .split(/[,\s]+/)
      .map((t) => t.replace(/^#/, '').trim())
      .filter(Boolean);
  }
  if (Array.isArray(raw)) {
    return raw
      .map((t) => String(t).replace(/^#/, '').trim())
      .filter(Boolean);
  }
  return [];
}

function clampPriority(v: unknown): 1 | 2 | 3 {
  const n = Number(v);
  if (n === 1) return 1;
  if (n === 3) return 3;
  return 2;
}

function stripFrontmatterAndNav(markdown: string): string {
  let body = markdown;
  if (body.startsWith('---\n') || body.startsWith('---\r\n')) {
    const lines = body.split(/\r?\n/);
    for (let i = 1; i < lines.length; i += 1) {
      if (lines[i].trim() === '---') {
        body = lines.slice(i + 1).join('\n');
        break;
      }
    }
  }
  const navStartIdx = body.indexOf(NAV_START);
  if (navStartIdx !== -1) {
    const navEndIdx = body.indexOf(NAV_END, navStartIdx);
    if (navEndIdx !== -1) {
      body = body.slice(0, navStartIdx) + body.slice(navEndIdx + NAV_END.length);
    } else {
      body = body.slice(0, navStartIdx);
    }
  }
  return body.trim();
}

function splitNotePreservingScaffold(existing: string): {
  frontmatter: string;
  body: string;
  navBlock: string;
} {
  let frontmatter = '';
  let rest = existing;

  if (rest.startsWith('---\n') || rest.startsWith('---\r\n')) {
    const match = rest.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n*/);
    if (match) {
      frontmatter = match[0];
      rest = rest.slice(match[0].length);
    }
  }

  let navBlock = '';
  let body = rest;
  const navStartIdx = rest.indexOf(NAV_START);
  if (navStartIdx !== -1) {
    const navEndIdx = rest.indexOf(NAV_END, navStartIdx);
    if (navEndIdx !== -1) {
      body = rest.slice(0, navStartIdx);
      navBlock = rest.slice(navStartIdx, navEndIdx + NAV_END.length);
    }
  }

  return {
    frontmatter,
    body: body.trim(),
    navBlock: navBlock.trim(),
  };
}

function decodeBase64Png(raw: string): Buffer {
  const cleaned = raw
    .replace(/^data:image\/png(?:;[^,]*)?;base64,/i, '')
    .replace(/\s+/g, '');
  const buf = Buffer.from(cleaned, 'base64');
  if (buf.length < PNG_MAGIC.length || !buf.subarray(0, 8).equals(PNG_MAGIC)) {
    throw new Error('Invalid PNG payload: missing PNG signature');
  }
  return buf;
}

export function isPathInsideDir(parentDir: string, candidatePath: string): boolean {
  const resolvedParent = path.resolve(parentDir);
  const resolvedCandidate = path.resolve(candidatePath);
  return (
    resolvedCandidate === resolvedParent ||
    resolvedCandidate.startsWith(resolvedParent + path.sep)
  );
}

export function assertPathInside(parentDir: string, candidatePath: string): string {
  const resolvedCandidate = path.resolve(candidatePath);
  if (!isPathInsideDir(parentDir, resolvedCandidate)) {
    throw new Error(`Path escapes allowed directory: ${candidatePath}`);
  }
  return resolvedCandidate;
}

async function atomicWriteFile(filePath: string, content: string | Buffer): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  await fs.writeFile(tmpPath, content);
  await fs.rename(tmpPath, filePath);
}

export class VaultService {
  readonly vaultRoot: string;
  private readonly pythonBin: string;
  private readonly runVaultctlFn: VaultctlRunner;
  private readonly sessionLocks = new Map<string, Promise<unknown>>();

  constructor(optionsOrRoot: string | VaultServiceOptions) {
    const options: VaultServiceOptions =
      typeof optionsOrRoot === 'string' ? { vaultRoot: optionsOrRoot } : optionsOrRoot;
    this.vaultRoot = path.resolve(options.vaultRoot);
    this.pythonBin = options.pythonBin ?? 'python3';
    this.runVaultctlFn =
      options.runVaultctl ??
      (async (args: string[]) => {
        const scriptPath = path.join(this.vaultRoot, '.ops', 'bin', 'vaultctl.py');
        try {
          const res = await execFileAsync(this.pythonBin, [scriptPath, ...args], {
            cwd: this.vaultRoot,
            maxBuffer: 10 * 1024 * 1024,
            env: {
              ...process.env,
              PYTHONUNBUFFERED: '1',
            },
          });
          return { stdout: res.stdout, stderr: res.stderr };
        } catch (err) {
          const e = err as { stderr?: string; stdout?: string; message?: string };
          const detail = (e.stderr || e.stdout || e.message || String(err)).trim();
          throw new Error(`vaultctl failed (${args.slice(0, 2).join(' ')}): ${detail}`);
        }
      });
  }

  async runVaultctl(args: string[]): Promise<{ stdout: string; stderr: string }> {
    return this.runVaultctlFn(args);
  }

  private async runBuildWithFallback(args: string[]): Promise<{ stdout: string; stderr: string }> {
    try {
      return await this.runVaultctl(args);
    } catch {
      return await this.runVaultctl([...args, '--no-png']);
    }
  }

  async readVaultConfig(): Promise<RawVaultConfig> {
    const cfgPath = path.join(this.vaultRoot, '.ops', 'config.yaml');
    try {
      const raw = await fs.readFile(cfgPath, 'utf-8');
      const parsed = YAML.parse(raw) as RawVaultConfig | null;
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  async discoverRoadmaps(): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    const cfg = await this.readVaultConfig();
    for (const [slug, entry] of Object.entries(cfg.roadmaps ?? {})) {
      const rawPath = typeof entry === 'string' ? entry : entry?.path;
      if (rawPath && SLUG_RE.test(slug)) {
        const abs = assertPathInside(this.vaultRoot, path.resolve(this.vaultRoot, rawPath));
        map.set(slug, abs);
      }
    }

    // Also discover any unregistered roadmaps in vault
    const walk = async (dir: string): Promise<void> => {
      let entries;
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        if (entry.name === '.roadmap') {
          const rpath = path.join(dir, '.roadmap', 'roadmap.yaml');
          if (await fileExists(rpath)) {
            try {
              const parsed = YAML.parse(await fs.readFile(rpath, 'utf-8')) as RawRoadmapYaml;
              if (parsed?.topic && SLUG_RE.test(parsed.topic) && !map.has(parsed.topic)) {
                map.set(parsed.topic, path.resolve(dir));
              }
            } catch {
              // ignore malformed yaml during discovery
            }
          }
          continue;
        }
        if (entry.name.startsWith('.')) continue;
        await walk(path.join(dir, entry.name));
      }
    };
    await walk(this.vaultRoot);
    return map;
  }

  async getTopicDir(slug: string): Promise<string> {
    if (!SLUG_RE.test(slug)) {
      throw new Error(`Invalid roadmap slug: ${slug}`);
    }
    const map = await this.discoverRoadmaps();
    const dir = map.get(slug);
    if (!dir) {
      throw new Error(`Roadmap not found: ${slug}`);
    }
    return dir;
  }

  validateNodeId(nodeId: string): void {
    if (!NODE_ID_RE.test(nodeId)) {
      throw new Error(`Invalid node id: ${nodeId}`);
    }
  }

  async hasPersistedBoard(topicDir: string, nodeId: string): Promise<boolean> {
    this.validateNodeId(nodeId);
    const studioRoot = path.join(topicDir, '.roadmap', 'studio');
    const boardPath = assertPathInside(studioRoot, path.join(studioRoot, nodeId, 'board.json'));
    return fileExists(boardPath);
  }

  async getNodeSessionEntry(
    topicDir: string,
    nodeId: string,
  ): Promise<{ sessionId: string; agentId?: string } | null> {
    this.validateNodeId(nodeId);
    const studioRoot = path.join(topicDir, '.roadmap', 'studio');
    const spath = assertPathInside(studioRoot, path.join(studioRoot, 'sessions.json'));
    try {
      const raw = JSON.parse(await fs.readFile(spath, 'utf-8')) as SessionsFile;
      const entry = raw.nodes?.[nodeId];
      if (!entry?.sessionId) return null;
      return { sessionId: entry.sessionId, agentId: entry.agentId };
    } catch {
      return null;
    }
  }

  async setNodeSessionId(
    topicDir: string,
    nodeId: string,
    sessionId: string,
    agentId?: string,
  ): Promise<void> {
    this.validateNodeId(nodeId);
    const studioRoot = path.join(topicDir, '.roadmap', 'studio');
    const spath = assertPathInside(studioRoot, path.join(studioRoot, 'sessions.json'));
    const writeSession = async (): Promise<void> => {
      let file: SessionsFile = { version: 1, nodes: {} };
      try {
        const parsed = JSON.parse(await fs.readFile(spath, 'utf-8')) as SessionsFile;
        if (parsed && typeof parsed.nodes === 'object' && parsed.nodes !== null) {
          file = parsed;
        }
      } catch {
        // create fresh sessions.json
      }
      file.nodes[nodeId] = {
        sessionId,
        ...(agentId ? { agentId } : {}),
        updatedAt: new Date().toISOString(),
      };
      await atomicWriteFile(spath, `${JSON.stringify(file, null, 2)}\n`);
    };
    const prev = this.sessionLocks.get(spath) ?? Promise.resolve();
    const task = prev.then(writeSession, writeSession);
    this.sessionLocks.set(
      spath,
      task.then(
        () => undefined,
        () => undefined,
      ),
    );
    await task;
  }

  private async resolveNoteRelPath(
    topicDir: string,
    rawNode: NonNullable<RawRoadmapYaml['nodes']>[number],
  ): Promise<string | null> {
    const candidates: string[] = [];
    if (rawNode.note) candidates.push(rawNode.note);
    if (rawNode.evidence && rawNode.evidence.endsWith('.md')) candidates.push(rawNode.evidence);
    candidates.push(`notes/${rawNode.code}-${safeFilename(rawNode.title)}.md`);
    candidates.push(`notes/${rawNode.id}.md`);

    const seen = new Set<string>();
    for (const rel of candidates) {
      if (seen.has(rel)) continue;
      seen.add(rel);
      const abs = path.resolve(topicDir, rel);
      if (await fileExists(abs)) {
        return toPosixPath(path.relative(topicDir, abs));
      }
    }
    return null;
  }

  private async readSessionNodeIds(topicDir: string): Promise<Set<string>> {
    const spath = path.join(topicDir, '.roadmap', 'studio', 'sessions.json');
    try {
      const raw = JSON.parse(await fs.readFile(spath, 'utf-8')) as {
        nodes?: Record<string, { sessionId?: string }>;
      };
      return new Set(
        Object.entries(raw.nodes ?? {})
          .filter(([, v]) => Boolean(v?.sessionId))
          .map(([k]) => k),
      );
    } catch {
      return new Set();
    }
  }

  async getRoadmapGraph(slug: string, asOf?: string): Promise<RoadmapGraph> {
    const topicDir = await this.getTopicDir(slug);
    const yamlPath = path.join(topicDir, '.roadmap', 'roadmap.yaml');
    const statePath = path.join(topicDir, '.roadmap', 'state.json');
    const effectiveAsOf = asOf && ISO_DATE_RE.test(asOf.trim()) ? asOf.trim() : localTodayIso();

    const [yamlRaw, yamlStat] = await Promise.all([
      fs.readFile(yamlPath, 'utf-8'),
      fs.stat(yamlPath),
    ]);
    const rawYaml = YAML.parse(yamlRaw) as RawRoadmapYaml;

    let stateJson: RawStateJson | null = null;
    let stateOutdatedByYaml = false;
    try {
      const stateStat = await fs.stat(statePath);
      if (stateStat.isFile()) {
        if (yamlStat.mtimeMs > stateStat.mtimeMs + 1) {
          stateOutdatedByYaml = true;
        } else {
          stateJson = JSON.parse(await fs.readFile(statePath, 'utf-8')) as RawStateJson;
        }
      }
    } catch {
      stateJson = null;
    }

    // If state.json is missing or older than roadmap.yaml, compute fresh read-only state via vaultctl
    if (!stateJson || stateOutdatedByYaml) {
      try {
        const { stdout } = await this.runVaultctl(['learn', 'state', slug, '--date', effectiveAsOf]);
        stateJson = JSON.parse(stdout) as RawStateJson;
      } catch {
        if (!stateJson && (await fileExists(statePath))) {
          stateJson = JSON.parse(await fs.readFile(statePath, 'utf-8')) as RawStateJson;
        }
      }
    }

    const needsLiveDateRefresh = !stateJson || stateJson.metrics?.as_of !== effectiveAsOf;
    const sessionNodeIds = await this.readSessionNodeIds(topicDir);
    const rawNodes = rawYaml.nodes ?? [];
    const nodeTitleMap = new Map(rawNodes.map((n) => [n.id, n.title]));

    const nodes: RoadmapNode[] = [];
    for (const rawNode of rawNodes) {
      const st = stateJson?.nodes?.[rawNode.id];
      const noteRelPath = await this.resolveNoteRelPath(topicDir, rawNode);
      const boardPath = path.join(topicDir, '.roadmap', 'studio', rawNode.id, 'board.json');
      const hasStudioBoard = await fileExists(boardPath);

      const exitCriteria: Record<string, string> = {};
      const srcCriteria = st?.exit_criteria ?? rawNode.exit_criteria ?? {};
      for (const [k, v] of Object.entries(srcCriteria)) {
        exitCriteria[String(k)] = String(v);
      }

      const rawLevel = clampLevel(st?.level ?? rawNode.level ?? 0);
      const effectiveLevel = clampLevel(st?.effective_level ?? rawLevel);
      const derivedState: NodeDerivedState =
        st?.derived_state ??
        (rawNode.status_override === 'waived'
          ? 'waived'
          : rawNode.status_override === 'pruned'
            ? 'pruned'
            : rawLevel === 0
              ? 'ready'
              : rawLevel === 1
                ? 'familiar'
                : rawLevel === 2
                  ? 'proficient'
                  : 'mastered');

      const stabilityDays = st?.stability_days ?? rawNode.stability_days ?? null;
      const lastReviewedAt = st?.last_reviewed_at ?? rawNode.last_reviewed_at ?? null;
      const nextReviewAt = st?.next_review_at ?? rawNode.next_review_at ?? null;
      const isLearnedState =
        derivedState === 'familiar' || derivedState === 'proficient' || derivedState === 'mastered';

      const retention = needsLiveDateRefresh
        ? computeRetention(stabilityDays, lastReviewedAt, effectiveAsOf)
        : (st?.retention ?? computeRetention(stabilityDays, lastReviewedAt, effectiveAsOf));
      const reviewDue = needsLiveDateRefresh
        ? Boolean(isLearnedState && nextReviewAt && nextReviewAt <= effectiveAsOf)
        : Boolean(st?.review_due ?? false);

      nodes.push({
        id: rawNode.id,
        code: rawNode.code,
        title: rawNode.title,
        stage: rawNode.stage,
        summary: st?.summary ?? rawNode.summary ?? '',
        level: rawLevel,
        effectiveLevel,
        derivedState,
        statusOverride: rawNode.status_override ?? null,
        overrideReason: rawNode.override_reason ?? null,
        waivedLevel: rawNode.waived_level != null ? clampLevel(rawNode.waived_level) : null,
        reviewDue,
        retention,
        stabilityDays,
        lastReviewedAt,
        nextReviewAt,
        reviewCount: Number(st?.review_count ?? rawNode.review_count ?? 0),
        estHours: Number(st?.est_hours ?? rawNode.est_hours ?? 1),
        remainingHoursToTarget: Number(st?.remaining_hours_to_target ?? rawNode.est_hours ?? 0),
        downstreamCount: Number(st?.downstream_count ?? 0),
        onCriticalPath: Boolean(st?.on_critical_path ?? false),
        unmetPrereqs: (st?.unmet_prereqs ?? []).map((u) => ({
          id: u.id,
          code: u.code,
          title: nodeTitleMap.get(u.id),
          need: clampLevel(u.need),
          have: clampLevel(u.have),
        })),
        softParents: st?.soft_parents ?? [],
        exitCriteria,
        noteRelPath,
        hasStudioBoard,
        hasSession: sessionNodeIds.has(rawNode.id),
      });
    }

    const stageDueCounts = new Map<string, number>();
    let liveReviewDueTotal = 0;
    for (const node of nodes) {
      if (node.reviewDue) {
        liveReviewDueTotal += 1;
        stageDueCounts.set(node.stage, (stageDueCounts.get(node.stage) ?? 0) + 1);
      }
    }

    const stages: RoadmapStage[] = (stateJson?.stages ?? []).map((s) => ({
      id: s.id,
      code: s.code,
      title: s.title,
      total: s.total,
      started: s.started,
      targetMet: s.target_met,
      ready: s.ready,
      reviewDue: needsLiveDateRefresh ? (stageDueCounts.get(s.id) ?? 0) : s.review_due,
      estHoursTotal: s.est_hours_total,
    }));

    const edges: RoadmapEdge[] = (rawYaml.edges ?? [])
      .filter((e) => !e.from.startsWith('ext:'))
      .map((e, idx) => ({
        id: `${e.from}->${e.to}#${idx}`,
        from: e.from,
        to: e.to,
        type: e.type === 'soft' ? 'soft' : 'hard',
        minLevel: clampLevel(e.min_level ?? 2),
        reason: e.reason,
      }));

    const m = stateJson?.metrics;
    return {
      slug,
      title: stateJson?.title ?? rawYaml.title ?? slug,
      goal: stateJson?.goal ?? rawYaml.goal ?? '',
      path: toPosixPath(path.relative(this.vaultRoot, topicDir)),
      asOf: effectiveAsOf,
      metrics: {
        targetLevel: clampLevel(m?.target_level ?? rawYaml.target_level ?? 2),
        totalActiveNodes: m?.total_active_nodes ?? nodes.length,
        totalPrunedNodes: m?.total_pruned_nodes ?? 0,
        targetMetNodes: m?.target_met_nodes ?? 0,
        readyCount: m?.ready_count ?? 0,
        lockedCount: m?.locked_count ?? 0,
        reviewDueTotal: needsLiveDateRefresh ? liveReviewDueTotal : (m?.review_due_total ?? liveReviewDueTotal),
        waivedCount: m?.waived_count ?? 0,
        totalEstHours: m?.total_est_hours ?? 0,
        remainingHoursToTarget: m?.remaining_hours_to_target ?? 0,
      },
      stages,
      nodes,
      edges,
      criticalPathIds: (stateJson?.critical_path ?? []).map((x) => x.id),
      recommendedNextIds: (stateJson?.recommended_next ?? []).map((x) => x.id),
    };
  }

  async getNodeContext(
    slug: string,
    nodeId: string,
  ): Promise<{
    topicDir: string;
    graph: RoadmapGraph;
    node: RoadmapNode;
    parents: NodeNeighborSummary[];
    children: NodeNeighborSummary[];
    noteMarkdown: string | null;
  }> {
    this.validateNodeId(nodeId);
    const topicDir = await this.getTopicDir(slug);
    const graph = await this.getRoadmapGraph(slug);
    const nodeMap = new Map(graph.nodes.map((n) => [n.id, n]));
    const node = nodeMap.get(nodeId);
    if (!node) {
      throw new Error(`Node not found: ${slug}/${nodeId}`);
    }

    const parentIds = new Set(graph.edges.filter((e) => e.to === nodeId).map((e) => e.from));
    const childIds = new Set(graph.edges.filter((e) => e.from === nodeId).map((e) => e.to));

    const toNeighbor = (n: RoadmapNode): NodeNeighborSummary => ({
      id: n.id,
      code: n.code,
      title: n.title,
      level: n.level,
      derivedState: n.derivedState,
    });

    const parents = [...parentIds]
      .map((id) => nodeMap.get(id))
      .filter((n): n is RoadmapNode => Boolean(n))
      .map(toNeighbor);
    const children = [...childIds]
      .map((id) => nodeMap.get(id))
      .filter((n): n is RoadmapNode => Boolean(n))
      .map(toNeighbor);

    let noteMarkdown: string | null = null;
    if (node.noteRelPath) {
      const noteAbs = assertPathInside(topicDir, path.resolve(topicDir, node.noteRelPath));
      try {
        const raw = await fs.readFile(noteAbs, 'utf-8');
        noteMarkdown = stripFrontmatterAndNav(raw);
      } catch {
        noteMarkdown = null;
      }
    }

    return { topicDir, graph, node, parents, children, noteMarkdown };
  }

  async readNoteExcerptForTarget(target: string): Promise<string | undefined> {
    if (!target) return undefined;
    if (target.includes('/') && !target.endsWith('.md')) {
      const [slug, nodeId] = target.split('/', 2);
      if (slug && nodeId) {
        try {
          const ctx = await this.getNodeContext(slug, nodeId);
          return ctx.noteMarkdown ? ctx.noteMarkdown.slice(0, 1600) : undefined;
        } catch {
          return undefined;
        }
      }
    }
    return this.readExcerptFromVaultRel(target);
  }

  private async readExcerptFromVaultRel(noteRel: string | null): Promise<string | undefined> {
    if (!noteRel) return undefined;
    try {
      const abs = assertPathInside(this.vaultRoot, path.resolve(this.vaultRoot, noteRel));
      const raw = await fs.readFile(abs, 'utf-8');
      const clean = stripFrontmatterAndNav(raw);
      return clean.length > 1600 ? `${clean.slice(0, 1600)}…` : clean;
    } catch {
      return undefined;
    }
  }

  private async mapReviewItems(rawToday: RawTodayOutput): Promise<ReviewPoolItem[]> {
    const graphCache = new Map<string, RoadmapGraph>();
    const items: ReviewPoolItem[] = [];

    for (const raw of rawToday.global_srs.today_reviews) {
      const isRoadmap = raw.kind === 'roadmap';
      let slug: string | undefined;
      let nodeId: string | undefined;
      let code: string | undefined;
      let level: MasteryLevel | undefined;
      let summary: string | undefined;

      if (isRoadmap && raw.target.includes('/')) {
        const [s, n] = raw.target.split('/', 2);
        slug = s;
        nodeId = n;
        try {
          let g = graphCache.get(s);
          if (!g) {
            g = await this.getRoadmapGraph(s);
            graphCache.set(s, g);
          }
          const found = g.nodes.find((x) => x.id === n);
          if (found) {
            code = found.code;
            level = found.level;
            summary = found.summary;
          }
        } catch {
          // best-effort enrichment
        }
      }

      const noteExcerpt = await this.readExcerptFromVaultRel(raw.note_rel);
      items.push({
        id: isRoadmap ? `roadmap:${raw.target}` : `note:${raw.target}`,
        kind: isRoadmap ? 'roadmap_node' : 'standalone_note',
        target: raw.target,
        source: raw.source,
        title: raw.title,
        slug,
        nodeId,
        code,
        level,
        noteRel: raw.note_rel ?? null,
        retention: raw.retention ?? null,
        nextReviewAt: raw.next_review_at ?? null,
        prompts: raw.prompts ?? [],
        summary,
        noteExcerpt,
      });
    }

    return items;
  }

  async getHomeSummary(asOf?: string): Promise<HomeSummaryResponse> {
    const args = ['today'];
    if (asOf) args.push('--date', asOf);
    const { stdout } = await this.runVaultctl(args);
    const raw = JSON.parse(stdout) as RawTodayOutput;
    const cfg = await this.readVaultConfig();

    const forecast30d: Record<string, number> = {};
    let nextUpcoming: { date: string; count: number } | null = null;
    for (const row of raw.global_srs.forecast_30d ?? []) {
      forecast30d[row.date] = row.count;
      if (!nextUpcoming && row.count > 0 && row.date >= raw.as_of) {
        nextUpcoming = { date: row.date, count: row.count };
      }
    }

    const todayReviews = await this.mapReviewItems(raw);

    const roadmaps: RoadmapCardSummary[] = [];
    for (const r of raw.roadmaps) {
      let goal = '';
      try {
        const g = await this.getRoadmapGraph(r.topic);
        goal = g.goal;
      } catch {
        // ignore
      }
      roadmaps.push({
        slug: r.topic,
        title: r.title,
        goal,
        path: r.path,
        targetLevel: clampLevel(r.target_level),
        targetMet: r.target_met,
        totalActive: r.total_active,
        readyCount: r.ready_count,
        reviewDue: r.review_due,
        remainingHours: r.remaining_hours,
        recommendedNext: r.recommended_next.map((n) => ({
          id: n.id,
          code: n.code,
          title: n.title,
          estHours: n.est_hours,
          onCriticalPath: n.on_critical_path,
          downstreamCount: n.downstream_count,
        })),
      });
    }

    const notesList = await this.listNotes(raw.as_of);

    return {
      asOf: raw.as_of,
      vaultName: cfg.vault_name ?? '个人知识库',
      reviewPool: {
        dailyReviewCap: raw.global_srs.daily_review_cap,
        totalActiveItems: raw.global_srs.total_active_items,
        reviewDueTotal: raw.global_srs.review_due_total,
        deferredReviewsCount: raw.global_srs.deferred_reviews_count,
        todayReviews,
        nextUpcoming,
        forecast30d,
      },
      roadmaps,
      notesSummary: {
        totalNotes: notesList.totalNotes,
        srsActiveCount: notesList.srsActiveCount,
        srsDueCount: notesList.srsDueCount,
        folders: notesList.folders,
      },
    };
  }

  private async readSrsStore(): Promise<Record<string, RawSrsItem>> {
    const srsPath = path.join(this.vaultRoot, '.ops', 'srs', 'items.yaml');
    try {
      const parsed = YAML.parse(await fs.readFile(srsPath, 'utf-8')) as RawSrsStore | null;
      return parsed?.items && typeof parsed.items === 'object' ? parsed.items : {};
    } catch {
      return {};
    }
  }

  private async buildMissingSrsIdIndex(
    srsItems: Record<string, RawSrsItem>,
  ): Promise<Map<string, RawSrsItem>> {
    const index = new Map<string, RawSrsItem>();
    for (const [rel, item] of Object.entries(srsItems)) {
      const sid = typeof item.srs_id === 'string' ? item.srs_id.trim() : '';
      if (!sid) continue;
      if (!(await fileExists(path.join(this.vaultRoot, rel)))) {
        index.set(sid, item);
      }
    }
    return index;
  }

  private buildVaultNoteItem(
    relPath: string,
    absPath: string,
    rawContent: string,
    mtimeIso: string,
    srsItems: Record<string, RawSrsItem>,
    missingSrsById: Map<string, RawSrsItem>,
    asOfIso: string,
  ): VaultNoteItem {
    const { frontmatter, body } = parseFrontmatterData(rawContent);
    const title = extractNoteTitle(absPath, frontmatter, body);
    const tags = normalizeFrontmatterTags(frontmatter.tags);
    const relInsideNotes = relPath.startsWith(`${NOTES_DIR_NAME}/`)
      ? relPath.slice(NOTES_DIR_NAME.length + 1)
      : relPath;
    const dirPart = path.posix.dirname(relInsideNotes);
    const folder = dirPart === '.' ? '' : dirPart;

    const fmSrsId = typeof frontmatter.srs_id === 'string' ? frontmatter.srs_id.trim() : '';
    const srs = srsItems[relPath] ?? (fmSrsId ? missingSrsById.get(fmSrsId) : undefined);
    let srsStatus: NoteSrsStatus = 'none';
    let retention: number | null = null;
    if (srs) {
      if (srs.paused) {
        srsStatus = 'paused';
      } else {
        const isDue = Boolean(srs.next_review_at && srs.next_review_at <= asOfIso);
        srsStatus = isDue ? 'due' : 'active';
      }
      retention = computeRetention(srs.stability_days, srs.last_reviewed_at, asOfIso);
    }

    return {
      path: relPath,
      title,
      folder,
      tags,
      updatedAt: mtimeIso,
      srsStatus,
      priority: srs ? clampPriority(srs.priority) : null,
      retention,
      stabilityDays: srs?.stability_days ?? null,
      nextReviewAt: srs?.next_review_at ?? null,
      reviewCount: Number(srs?.review_count ?? 0),
      prompts: Array.isArray(srs?.prompts) ? srs.prompts.map(String) : [],
    };
  }

  async listNotes(asOf?: string): Promise<NotesListResponse> {
    const effectiveAsOf = asOf && ISO_DATE_RE.test(asOf.trim()) ? asOf.trim() : localTodayIso();
    const notesRoot = path.join(this.vaultRoot, NOTES_DIR_NAME);
    const srsItems = await this.readSrsStore();
    const missingSrsById = await this.buildMissingSrsIdIndex(srsItems);
    const notes: VaultNoteItem[] = [];

    if (await dirExists(notesRoot)) {
      const walk = async (dir: string): Promise<void> => {
        let entries;
        try {
          entries = await fs.readdir(dir, { withFileTypes: true });
        } catch {
          return;
        }
        for (const entry of entries) {
          if (entry.name.startsWith('.')) continue;
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            if (entry.name === 'assets') continue;
            await walk(full);
          } else if (entry.isFile() && entry.name.endsWith('.md')) {
            try {
              const [raw, st] = await Promise.all([fs.readFile(full, 'utf-8'), fs.stat(full)]);
              const relPath = toPosixPath(path.relative(this.vaultRoot, full));
              const item = this.buildVaultNoteItem(
                relPath,
                full,
                raw,
                st.mtime.toISOString(),
                srsItems,
                missingSrsById,
                effectiveAsOf,
              );
              notes.push(item);
            } catch {
              // skip unreadable note
            }
          }
        }
      };
      await walk(notesRoot);
    }

    notes.sort((a, b) => {
      const dueDiff = (b.srsStatus === 'due' ? 1 : 0) - (a.srsStatus === 'due' ? 1 : 0);
      if (dueDiff !== 0) return dueDiff;
      return b.updatedAt.localeCompare(a.updatedAt);
    });

    const srsActiveCount = notes.filter(
      (n) => n.srsStatus === 'active' || n.srsStatus === 'due',
    ).length;
    const srsDueCount = notes.filter((n) => n.srsStatus === 'due').length;

    return {
      asOf: effectiveAsOf,
      notesDir: NOTES_DIR_NAME,
      totalNotes: notes.length,
      srsActiveCount,
      srsDueCount,
      folders: buildNoteFoldersSummary(notes),
      notes,
    };
  }

  private resolveNoteInNotesDir(relPath: string): { absPath: string; relPath: string } {
    const trimmed = relPath.trim().replace(/^\/+/, '');
    if (!trimmed || !trimmed.endsWith('.md')) {
      throw new Error(`Invalid note path: ${relPath}`);
    }
    const notesRoot = path.join(this.vaultRoot, NOTES_DIR_NAME);
    const absPath = assertPathInside(notesRoot, path.resolve(this.vaultRoot, trimmed));
    return { absPath, relPath: toPosixPath(path.relative(this.vaultRoot, absPath)) };
  }

  async getNoteContent(relPath: string, asOf?: string): Promise<NoteContentResponse> {
    const { absPath, relPath: normalizedRel } = this.resolveNoteInNotesDir(relPath);
    if (!(await fileExists(absPath))) {
      throw new Error(`Note not found: ${normalizedRel}`);
    }
    const effectiveAsOf = asOf && ISO_DATE_RE.test(asOf.trim()) ? asOf.trim() : localTodayIso();
    const [raw, st, srsItems] = await Promise.all([
      fs.readFile(absPath, 'utf-8'),
      fs.stat(absPath),
      this.readSrsStore(),
    ]);
    const missingSrsById = await this.buildMissingSrsIdIndex(srsItems);
    const note = this.buildVaultNoteItem(
      normalizedRel,
      absPath,
      raw,
      st.mtime.toISOString(),
      srsItems,
      missingSrsById,
      effectiveAsOf,
    );
    return {
      note,
      markdown: stripFrontmatterAndNav(raw),
    };
  }

  async resolveNoteAsset(assetRelPath: string): Promise<string> {
    const cleaned = assetRelPath.trim();
    if (!cleaned || cleaned.includes('\0') || cleaned.startsWith('/')) {
      throw new Error(`Invalid asset path: ${assetRelPath}`);
    }
    const notesRoot = path.join(this.vaultRoot, NOTES_DIR_NAME);
    const directAbs = assertPathInside(notesRoot, path.resolve(notesRoot, cleaned));
    const relInsideNotes = toPosixPath(path.relative(notesRoot, directAbs));
    if (!relInsideNotes || relInsideNotes.split('/').some((seg) => !seg || seg.startsWith('.'))) {
      throw new Error(`Invalid asset path: ${assetRelPath}`);
    }
    if (await fileExists(directAbs)) {
      return directAbs;
    }

    // RichMarkdown strips leading `assets/` prefixes, so probe `assets/` along each folder ancestor
    const parts = relInsideNotes.split('/');
    for (let i = parts.length - 1; i >= 0; i -= 1) {
      const candidate = assertPathInside(
        notesRoot,
        path.join(notesRoot, ...parts.slice(0, i), 'assets', ...parts.slice(i)),
      );
      if (await fileExists(candidate)) {
        return candidate;
      }
    }

    // Obsidian shortest-path attachment lookup strictly inside Notes/
    if (await dirExists(notesRoot)) {
      const targetSuffix = `/${relInsideNotes}`;
      const targetBase = path.posix.basename(relInsideNotes);
      let baseMatch: string | null = null;
      const search = async (dir: string): Promise<string | null> => {
        let entries;
        try {
          entries = await fs.readdir(dir, { withFileTypes: true });
        } catch {
          return null;
        }
        for (const entry of entries) {
          if (entry.name.startsWith('.')) continue;
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            const nested = await search(full);
            if (nested) return nested;
          } else if (entry.isFile()) {
            const rel = toPosixPath(path.relative(notesRoot, full));
            if (`/${rel}`.endsWith(targetSuffix)) {
              return assertPathInside(notesRoot, full);
            }
            if (!baseMatch && entry.name === targetBase) {
              baseMatch = assertPathInside(notesRoot, full);
            }
          }
        }
        return null;
      };
      const found = (await search(notesRoot)) ?? baseMatch;
      if (found) return found;
    }

    return directAbs;
  }

  async mutateNoteSrs(req: NoteSrsMutationRequest): Promise<NoteSrsMutationResponse> {
    const { absPath, relPath } = this.resolveNoteInNotesDir(req.path);
    if (!(await fileExists(absPath))) {
      throw new Error(`Note not found: ${relPath}`);
    }

    let args: string[];
    switch (req.action) {
      case 'add': {
        args = ['srs', 'add', relPath];
        if (req.priority && [1, 2, 3].includes(req.priority)) {
          args.push('--priority', String(req.priority));
        }
        for (const prompt of req.prompts ?? []) {
          const clean = prompt.trim();
          if (clean) args.push('--prompt', clean);
        }
        break;
      }
      case 'pause':
        args = ['srs', 'pause', relPath];
        break;
      case 'resume':
        args = ['srs', 'resume', relPath];
        break;
      case 'remove':
        args = ['srs', 'remove', relPath];
        break;
      default:
        throw new Error(`Invalid SRS action: ${String(req.action)}`);
    }

    const res = await this.runVaultctl(args);
    await this.runVaultctl(['build', '--no-png', '--no-canvas']);
    const updated = await this.getNoteContent(relPath);
    return {
      ok: true,
      output: res.stdout.trim(),
      note: updated.note,
    };
  }

  async getReviewPool(asOf?: string): Promise<ReviewPoolResponse> {
    const home = await this.getHomeSummary(asOf);
    return {
      asOf: home.asOf,
      dailyReviewCap: home.reviewPool.dailyReviewCap,
      totalActiveItems: home.reviewPool.totalActiveItems,
      reviewDueTotal: home.reviewPool.reviewDueTotal,
      deferredReviewsCount: home.reviewPool.deferredReviewsCount,
      items: home.reviewPool.todayReviews,
      nextUpcoming: home.reviewPool.nextUpcoming,
    };
  }

  async resolveTopicAsset(slug: string, assetRelPath: string): Promise<string> {
    const topicDir = await this.getTopicDir(slug);
    const assetsDir = path.join(topicDir, 'assets');
    return assertPathInside(assetsDir, path.resolve(assetsDir, assetRelPath));
  }

  async saveSketchPng(
    topicDir: string,
    nodeId: string,
    pngBase64: string,
    index = 0,
  ): Promise<string> {
    this.validateNodeId(nodeId);
    const buf = decodeBase64Png(pngBase64);
    const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const suffix = index > 0 ? `-${index + 1}` : '';
    const fileName = `${nodeId}-${ts}${suffix}.png`;
    const sketchesDir = path.join(topicDir, 'assets', 'sketches');
    const targetAbs = assertPathInside(sketchesDir, path.join(sketchesDir, fileName));
    await atomicWriteFile(targetAbs, buf);
    return toPosixPath(path.relative(topicDir, targetAbs));
  }

  async writeNodeNoteNonDestructive(
    slug: string,
    nodeId: string,
    noteMarkdown: string,
    savedSketches: Array<{ relPath: string; title?: string }>,
    writeMode: ArchiveWriteMode = 'replace',
  ): Promise<string> {
    this.validateNodeId(nodeId);
    const topicDir = await this.getTopicDir(slug);
    const { stdout } = await this.runVaultctl(['learn', 'note', slug, nodeId, '--create']);
    const noteAbsRaw = stdout.trim().split(/\r?\n/).pop()?.trim();
    if (!noteAbsRaw) {
      throw new Error(`vaultctl learn note returned empty path for ${slug}/${nodeId}`);
    }
    const noteAbs = assertPathInside(topicDir, path.resolve(topicDir, noteAbsRaw));

    let existing = '';
    try {
      existing = await fs.readFile(noteAbs, 'utf-8');
    } catch {
      existing = '';
    }

    const { frontmatter, body: existingBody, navBlock } = splitNotePreservingScaffold(existing);
    let cleanBody = stripFrontmatterAndNav(noteMarkdown);

    const unlinkedSketches = savedSketches.filter((s) => !cleanBody.includes(s.relPath));
    if (unlinkedSketches.length > 0) {
      const sketchLines = unlinkedSketches.map((s, idx) => {
        const label = s.title?.trim() || `手绘草图 ${idx + 1}`;
        // Notes live in notes/, sketches live in assets/sketches/
        return `![${label}](../${s.relPath})`;
      });
      cleanBody = `${cleanBody}\n\n## 手绘演草\n\n${sketchLines.join('\n\n')}`;
    }

    const shouldAppend = writeMode === 'append' && !isBlankNoteScaffold(existingBody);
    const finalBody = shouldAppend
      ? `${existingBody}\n\n---\n\n${cleanBody.trim()}`
      : cleanBody.trim();

    const parts: string[] = [];
    if (frontmatter) {
      parts.push(frontmatter.trimEnd());
    }
    parts.push(finalBody);
    if (navBlock) {
      parts.push(navBlock);
    }

    const finalContent = `${parts.join('\n\n')}\n`;
    await atomicWriteFile(noteAbs, finalContent);
    return toPosixPath(path.relative(topicDir, noteAbs));
  }

  async confirmArchive(
    slug: string,
    nodeId: string,
    req: ArchiveConfirmRequest,
  ): Promise<ArchiveConfirmResponse> {
    this.validateNodeId(nodeId);
    const topicDir = await this.getTopicDir(slug);
    if (![1, 2, 3].includes(req.level)) {
      throw new Error(`Invalid mastery level: ${req.level}`);
    }
    if (!req.noteMarkdown?.trim()) {
      throw new Error('noteMarkdown is required');
    }
    const writeMode: ArchiveWriteMode = req.writeMode === 'append' ? 'append' : 'replace';

    const savedSketchEntries: Array<{ relPath: string; title?: string }> = [];
    for (let i = 0; i < (req.sketches ?? []).length; i += 1) {
      const sk = req.sketches![i];
      if (!sk?.pngBase64) continue;
      const relPath = await this.saveSketchPng(topicDir, nodeId, sk.pngBase64, i);
      savedSketchEntries.push({ relPath, title: sk.title });
    }

    const noteRelPath = await this.writeNodeNoteNonDestructive(
      slug,
      nodeId,
      req.noteMarkdown,
      savedSketchEntries,
      writeMode,
    );

    const assessArgs = [
      'learn',
      'assess',
      slug,
      nodeId,
      '--level',
      String(req.level),
      '--evidence',
      noteRelPath,
    ];
    if (req.summary?.trim()) {
      assessArgs.push('--note', req.summary.trim());
    }
    const assessRes = await this.runVaultctl(assessArgs);
    const buildRes = await this.runBuildWithFallback(['build', '--topic', slug]);

    const { node } = await this.getNodeContext(slug, nodeId);
    return {
      ok: true,
      noteRelPath,
      savedSketches: savedSketchEntries.map((s) => s.relPath),
      assessOutput: assessRes.stdout.trim(),
      buildOutput: buildRes.stdout.trim(),
      node,
    };
  }

  async applyNodeOverride(
    slug: string,
    nodeId: string,
    req: OverrideRequest,
  ): Promise<RoadmapNode> {
    this.validateNodeId(nodeId);
    if (!['waived', 'pruned', 'none'].includes(req.state)) {
      throw new Error(`Invalid override state: ${req.state}`);
    }
    const args = ['learn', 'override', slug, nodeId, '--state', req.state];
    if (req.state === 'waived' && req.waivedLevel) {
      args.push('--waived-level', String(req.waivedLevel));
    }
    if (req.reason?.trim()) {
      args.push('--reason', req.reason.trim());
    }
    await this.runVaultctl(args);
    await this.runBuildWithFallback(['build', '--topic', slug]);
    const { node } = await this.getNodeContext(slug, nodeId);
    return node;
  }

  async gradeReviewItem(req: ReviewPoolGradeRequest): Promise<ReviewPoolGradeResponse> {
    if (!req.target?.trim()) {
      throw new Error('target is required');
    }
    if (!['solid', 'shaky', 'forgotten'].includes(req.quality)) {
      throw new Error(`Invalid review quality: ${req.quality}`);
    }
    const args = ['srs', 'review', req.target.trim(), '--quality', req.quality];
    if (req.note?.trim()) {
      args.push('--note', req.note.trim());
    }
    const res = await this.runVaultctl(args);

    const isRoadmap = req.target.includes('/') && !req.target.endsWith('.md');
    const buildArgs = isRoadmap
      ? ['build', '--topic', req.target.split('/', 1)[0]]
      : ['build'];
    await this.runBuildWithFallback(buildArgs);

    const pool = await this.getReviewPool();
    return {
      ok: true,
      target: req.target.trim(),
      quality: req.quality,
      output: res.stdout.trim(),
      remainingDue: pool.reviewDueTotal,
    };
  }
}
