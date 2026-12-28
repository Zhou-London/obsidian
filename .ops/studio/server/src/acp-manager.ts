import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import type {
  PermissionOption,
  PermissionRequestEvent,
  PermissionResolveRequest,
  ToolEventSummary,
} from '../../shared/types.js';

export type AcpContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; mimeType: string; data: string }
  | { type: 'audio'; mimeType: string; data: string };

export interface AcpConfigOptionChoice {
  value: string;
  name?: string;
}

export interface AcpConfigOption {
  id: string;
  name?: string;
  currentValue?: string;
  options?: AcpConfigOptionChoice[];
}

export interface AcpTurnHandlers {
  onChunk?: (delta: string, fullText: string) => void;
  onToolEvent?: (tool: ToolEventSummary) => void;
}

export interface AcpPromptResult {
  stopReason: string;
  text: string;
}

export interface PermissionPolicyContext {
  vaultRoot: string;
  allowedWriteDirs: string[]; // e.g. <topicDir>/notes and <topicDir>/.roadmap/studio
}

export interface PermissionDecision {
  action: 'allow' | 'ask';
  reason: string;
  toolName: string;
  title: string;
  description: string;
  command?: string;
  targetPath?: string;
}

interface RawPermissionParams {
  sessionId?: string;
  toolCall?: {
    toolCallId?: string;
    title?: string;
    name?: string;
    kind?: string;
    rawInput?: Record<string, unknown>;
    locations?: Array<{ path?: string }>;
  };
  options?: PermissionOption[];
}

const SHELL_METACHARS_RE = /[;&|`$><\n\r]/;
const SAFE_VAULTCTL_CMD_RE =
  /^(?:python3|\/usr\/bin\/python3)\s+(?:\.\/)?\.ops\/bin\/vaultctl\.py\s+(?:today|srs|learn|build)(?:\s+[^\s;&|`$><]+)*$/;
const READ_TOOL_NAMES = new Set([
  'read_file',
  'view_file',
  'list_dir',
  'find_by_name',
  'grep_search',
  'read_resource',
  'list_resources',
]);
const WRITE_TOOL_NAMES = new Set([
  'write_file',
  'edit_file',
  'write_to_file',
  'replace_file_content',
  'multi_replace_file_content',
]);
const EXEC_TOOL_NAMES = new Set(['run_command', 'bash', 'shell', 'execute', 'terminal']);
const STUDIO_MCP_TOOL_NAMES = new Set([
  'studio_upsert_knowledge_card',
  'studio_render_interactive_widget',
  'studio_push_quiz',
  'studio_open_sketch_pad',
  'studio_propose_archive',
  'studio_get_board_state',
]);

/**
 * Translate raw ACP tool titles / internal file paths / MCP tool names into clean Chinese UI labels.
 * Ensures no internal `.gemini/` paths or raw MCP identifiers leak into user-visible chat capsules.
 */
export function humanizeToolLabel(rawTitle: string, rawKind?: string): string {
  const text = rawTitle.trim();
  const lower = text.toLowerCase();
  const kind = (rawKind ?? '').toLowerCase();

  // Internal MCP schema/config file reads (e.g., File ../../home/Zhou/.gemini/antigravity-cli/mcp/studio/*.json)
  if (
    lower.includes('.gemini/') ||
    lower.includes('/mcp/studio/') ||
    lower.includes('antigravity-cli/mcp')
  ) {
    return '准备白板工具';
  }

  // Embedded Studio MCP tools (handles raw name, `MCP Tool studio_*`, or `mcp__studio__*`)
  if (lower.includes('studio_upsert_knowledge_card')) return '更新白板知识卡';
  if (lower.includes('studio_render_interactive_widget')) return '生成交互实验组件';
  if (lower.includes('studio_push_quiz')) return '推送测试题';
  if (lower.includes('studio_open_sketch_pad')) return '打开演草白板';
  if (lower.includes('studio_propose_archive')) return '提交归档提案';
  if (lower.includes('studio_get_board_state')) return '查看白板状态';

  if (lower.includes('vaultctl')) return '同步知识库状态';

  // Raw file paths or read tools
  if (lower.includes('/notes/') || lower.endsWith('.md')) return '查阅节点笔记';
  if (
    kind === 'read' ||
    lower.startsWith('file ') ||
    lower.startsWith('read_file') ||
    lower.startsWith('view_file') ||
    lower.includes('/.roadmap/')
  ) {
    return '查阅学习资料';
  }
  if (lower.startsWith('mcp tool ') || lower.startsWith('mcp__')) return '调用白板工具';
  if (text.includes('/') || text.includes('\\')) return '整理学习资料';

  return text || '整理学习内容';
}

function isPathInsideDir(parentDir: string, targetPath: string): boolean {
  const parent = path.resolve(parentDir);
  const target = path.resolve(targetPath);
  return target === parent || target.startsWith(parent + path.sep);
}

function resolveCandidatePath(vaultRoot: string, raw: string): string {
  if (path.isAbsolute(raw)) return path.resolve(raw);
  return path.resolve(vaultRoot, raw);
}

function extractString(obj: Record<string, unknown> | undefined, keys: string[]): string | undefined {
  if (!obj) return undefined;
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  }
  return undefined;
}

/**
 * Pure, testable tiered permission evaluator for ACP `session/request_permission`.
 * Default-deny to user confirmation (`ask`).
 * Auto-allows ONLY:
 * 1) Our `studio` MCP tools
 * 2) Read-only tools inside `vaultRoot` (excluding `.git`)
 * 3) Single-command `python3 .ops/bin/vaultctl.py ...` without shell metacharacters
 * 4) File writes strictly inside `<topicDir>/notes/` or `<topicDir>/.roadmap/studio/`
 */
export function evaluatePermissionPolicy(
  params: RawPermissionParams,
  ctx: PermissionPolicyContext
): PermissionDecision {
  const tc = params.toolCall ?? {};
  const rawInput = tc.rawInput ?? {};
  const explicitToolName = (
    tc.name ||
    extractString(rawInput, ['tool', 'tool_name', 'name']) ||
    ''
  )
    .trim()
    .toLowerCase();
  const toolName = (
    tc.name ||
    extractString(rawInput, ['tool', 'tool_name', 'name']) ||
    tc.title ||
    tc.kind ||
    'unknown_tool'
  ).trim();
  const lowerTool = toolName.toLowerCase();
  const kind = (tc.kind ?? '').toLowerCase();

  const command = extractString(rawInput, ['CommandLine', 'command', 'cmd', 'script']);
  const rawPath =
    extractString(rawInput, ['Path', 'path', 'file_path', 'TargetFile', 'filePath', 'DirectoryPath']) ||
    tc.locations?.find((l) => typeof l?.path === 'string')?.path;
  const resolvedPath = rawPath ? resolveCandidatePath(ctx.vaultRoot, rawPath) : undefined;
  const serverName = extractString(rawInput, ['serverName', 'server_name', 'ServerName']);

  const baseInfo = {
    toolName,
    title: tc.title || toolName,
    description: command
      ? `请求执行命令：${command}`
      : resolvedPath
        ? `请求访问路径：${resolvedPath}`
        : `请求调用工具：${toolName}`,
    command,
    targetPath: resolvedPath,
  };

  const isExecOrDelete =
    Boolean(command) ||
    kind === 'execute' ||
    kind === 'delete' ||
    EXEC_TOOL_NAMES.has(lowerTool) ||
    EXEC_TOOL_NAMES.has(explicitToolName);
  const isWriteOrEdit =
    kind === 'edit' ||
    kind === 'write' ||
    WRITE_TOOL_NAMES.has(lowerTool) ||
    WRITE_TOOL_NAMES.has(explicitToolName);

  // 1) Our embedded studio MCP server tools (NEVER bypass for execute/delete/write/edit or shell commands)
  const isExplicitStudioTool =
    serverName === 'studio' ||
    explicitToolName.startsWith('mcp__studio__') ||
    explicitToolName.startsWith('studio:') ||
    STUDIO_MCP_TOOL_NAMES.has(explicitToolName);
  const isTitleOnlyStudioTool =
    !explicitToolName &&
    !resolvedPath &&
    (kind === '' || kind === 'other') &&
    (STUDIO_MCP_TOOL_NAMES.has(lowerTool) || lowerTool.startsWith('mcp__studio__'));

  if (!isExecOrDelete && !isWriteOrEdit && (isExplicitStudioTool || isTitleOnlyStudioTool)) {
    return { ...baseInfo, action: 'allow', reason: 'studio_mcp_tool' };
  }

  // 2) Read-only file tools strictly within vaultRoot (and not .git)
  if (!isExecOrDelete && !isWriteOrEdit && (kind === 'read' || READ_TOOL_NAMES.has(lowerTool))) {
    const gitDir = path.join(path.resolve(ctx.vaultRoot), '.git');
    if (!resolvedPath) {
      return { ...baseInfo, action: 'allow', reason: 'vault_read_tool' };
    }
    if (isPathInsideDir(ctx.vaultRoot, resolvedPath) && !isPathInsideDir(gitDir, resolvedPath)) {
      return { ...baseInfo, action: 'allow', reason: 'vault_read_inside_root' };
    }
    return { ...baseInfo, action: 'ask', reason: 'read_outside_vault' };
  }

  // 3) Shell command execution: only clean single-command vaultctl.py
  if (isExecOrDelete) {
    if (
      kind !== 'delete' &&
      command &&
      !SHELL_METACHARS_RE.test(command) &&
      SAFE_VAULTCTL_CMD_RE.test(command.trim())
    ) {
      return { ...baseInfo, action: 'allow', reason: 'safe_vaultctl_command' };
    }
    return { ...baseInfo, action: 'ask', reason: 'untrusted_shell_command' };
  }

  // 4) File write/edit tools: strictly inside allowed node notes/ or .roadmap/studio/
  if (isWriteOrEdit) {
    if (
      resolvedPath &&
      isPathInsideDir(ctx.vaultRoot, resolvedPath) &&
      ctx.allowedWriteDirs.some((allowed) => isPathInsideDir(allowed, resolvedPath))
    ) {
      return { ...baseInfo, action: 'allow', reason: 'allowed_studio_or_notes_write' };
    }
    return { ...baseInfo, action: 'ask', reason: 'write_outside_allowed_dirs' };
  }

  return { ...baseInfo, action: 'ask', reason: 'default_ask_user' };
}

export interface AcpManagerOptions {
  vaultRoot: string;
  agyBin?: string;
  getMcpUrl: () => string;
  getAllowedWriteDirs: () => Promise<string[]>;
  resolveRoomKeyForSession: (sessionId: string) => string | undefined;
  onPermissionRequest: (event: PermissionRequestEvent) => void;
  onPermissionResolved?: (roomKey: string, requestId: string, decision: string) => void;
  permissionTimeoutMs?: number;
}

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

interface ActiveTurnState {
  turnId: string;
  sessionId: string;
  text: string;
  handlers: AcpTurnHandlers;
  silent: boolean;
}

interface PendingPermissionEntry {
  event: PermissionRequestEvent;
  resolve: (result: { outcome: { outcome: 'selected'; optionId: string } | { outcome: 'cancelled' } }) => void;
  timer: NodeJS.Timeout;
}

export interface IAcpManager {
  isConnected(): boolean;
  isRoomBusy(roomKey: string): boolean;
  ensureSession(existingSessionId: string | null): Promise<string>;
  runPrompt(options: {
    sessionId: string;
    roomKey: string;
    turnId: string;
    blocks: AcpContentBlock[];
    fastLowEffort?: boolean;
    silent?: boolean;
    handlers?: AcpTurnHandlers;
  }): Promise<AcpPromptResult>;
  cancelSession(sessionId: string): Promise<void>;
  resolvePermission(requestId: string, req: PermissionResolveRequest): boolean;
  getPendingPermissions(): PermissionRequestEvent[];
  shutdown(): Promise<void>;
}

export class AcpManager implements IAcpManager {
  private readonly vaultRoot: string;
  private readonly agyBin: string;
  private readonly getMcpUrl: () => string;
  private readonly getAllowedWriteDirs: () => Promise<string[]>;
  private readonly resolveRoomKeyForSession: (sessionId: string) => string | undefined;
  private readonly onPermissionRequest: (event: PermissionRequestEvent) => void;
  private readonly onPermissionResolved?: (roomKey: string, requestId: string, decision: string) => void;
  private readonly permissionTimeoutMs: number;

  private proc: ChildProcessWithoutNullStreams | null = null;
  private initialized = false;
  private startingPromise: Promise<void> | null = null;
  private stdoutBuffer = '';
  private stderrTail: string[] = [];
  private rpcSeq = 0;

  private readonly pendingRpcs = new Map<number, PendingRpc>();
  private readonly loadedSessions = new Set<string>();
  private readonly sessionConfigs = new Map<string, AcpConfigOption[]>();
  private readonly activeTurnBySession = new Map<string, ActiveTurnState>();
  private readonly busyRooms = new Set<string>();
  private readonly pendingPermissions = new Map<string, PendingPermissionEntry>();

  constructor(options: AcpManagerOptions) {
    this.vaultRoot = path.resolve(options.vaultRoot);
    this.agyBin =
      options.agyBin ??
      process.env.AGY_BIN ??
      path.join(os.homedir(), '.local', 'bin', 'agy');
    this.getMcpUrl = options.getMcpUrl;
    this.getAllowedWriteDirs = options.getAllowedWriteDirs;
    this.resolveRoomKeyForSession = options.resolveRoomKeyForSession;
    this.onPermissionRequest = options.onPermissionRequest;
    this.onPermissionResolved = options.onPermissionResolved;
    this.permissionTimeoutMs = options.permissionTimeoutMs ?? 60_000;
  }

  isConnected(): boolean {
    return Boolean(this.proc && !this.proc.killed && this.initialized);
  }

  isRoomBusy(roomKey: string): boolean {
    return this.busyRooms.has(roomKey);
  }

  getPendingPermissions(): PermissionRequestEvent[] {
    return [...this.pendingPermissions.values()].map((e) => e.event);
  }

  private async ensureStarted(): Promise<void> {
    if (this.isConnected()) return;
    if (this.startingPromise) {
      await this.startingPromise;
      return;
    }

    this.startingPromise = (async () => {
      this.cleanupProcessState(new Error('Restarting agy acp process'));
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        SSH_CONNECTION: process.env.SSH_CONNECTION || '1',
      };
      const child = spawn(this.agyBin, ['acp'], {
        cwd: this.vaultRoot,
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      this.proc = child;
      this.stdoutBuffer = '';
      this.stderrTail = [];

      child.stdout.setEncoding('utf-8');
      child.stdout.on('data', (chunk: string) => this.handleStdoutChunk(chunk));

      child.stderr.setEncoding('utf-8');
      child.stderr.on('data', (chunk: string) => {
        for (const line of chunk.split(/\r?\n/)) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          this.stderrTail.push(trimmed);
          if (this.stderrTail.length > 40) this.stderrTail.shift();
        }
      });

      child.on('exit', (code, signal) => {
        if (this.proc === child) {
          this.cleanupProcessState(
            new Error(
              `agy acp exited unexpectedly (code=${code}, signal=${signal}): ${this.stderrTail.slice(-5).join(' | ')}`
            )
          );
        }
      });

      child.on('error', (err) => {
        if (this.proc === child) {
          this.cleanupProcessState(err);
        }
      });

      await this.sendRequest(
        'initialize',
        {
          protocolVersion: 1,
          clientCapabilities: {},
          clientInfo: { name: 'vault-study-studio', version: '1.0.0' },
        },
        30_000
      );
      this.initialized = true;
    })();

    try {
      await this.startingPromise;
    } finally {
      this.startingPromise = null;
    }
  }

  private cleanupProcessState(err: Error): void {
    this.initialized = false;
    this.loadedSessions.clear();
    this.sessionConfigs.clear();
    this.proc = null;

    for (const [, rpc] of this.pendingRpcs) {
      clearTimeout(rpc.timer);
      rpc.reject(err);
    }
    this.pendingRpcs.clear();

    for (const [reqId, entry] of this.pendingPermissions) {
      clearTimeout(entry.timer);
      entry.resolve({ outcome: { outcome: 'cancelled' } });
      this.pendingPermissions.delete(reqId);
    }
  }

  private sendRaw(payload: unknown): void {
    if (!this.proc || !this.proc.stdin.writable) {
      throw new Error('agy acp process stdin is not writable');
    }
    this.proc.stdin.write(`${JSON.stringify(payload)}\n`);
  }

  private sendRequest<T = unknown>(
    method: string,
    params: Record<string, unknown>,
    timeoutMs = 180_000
  ): Promise<T> {
    const id = ++this.rpcSeq;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRpcs.delete(id);
        reject(new Error(`ACP request timeout (${method}, ${timeoutMs}ms)`));
      }, timeoutMs);

      this.pendingRpcs.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
        timer,
      });

      try {
        this.sendRaw({ jsonrpc: '2.0', id, method, params });
      } catch (err) {
        clearTimeout(timer);
        this.pendingRpcs.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  private handleStdoutChunk(chunk: string): void {
    this.stdoutBuffer += chunk;
    while (true) {
      const idx = this.stdoutBuffer.indexOf('\n');
      if (idx === -1) break;
      const line = this.stdoutBuffer.slice(0, idx).trim();
      this.stdoutBuffer = this.stdoutBuffer.slice(idx + 1);
      if (!line) continue;

      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }
      this.dispatchInbound(msg);
    }
  }

  private dispatchInbound(msg: Record<string, unknown>): void {
    const hasMethod = typeof msg.method === 'string';
    const hasId = msg.id !== undefined && msg.id !== null;

    // 1) Server-to-client request (e.g. session/request_permission)
    if (hasMethod && hasId) {
      void this.handleServerRequest(msg.id as string | number, msg.method as string, msg.params);
      return;
    }

    // 2) Notification (e.g. session/update)
    if (hasMethod && !hasId) {
      if (msg.method === 'session/update') {
        this.handleSessionUpdate(msg.params as Record<string, unknown>);
      }
      return;
    }

    // 3) Response to our outbound request
    if (hasId && typeof msg.id === 'number') {
      const pending = this.pendingRpcs.get(msg.id);
      if (!pending) return;
      this.pendingRpcs.delete(msg.id);
      clearTimeout(pending.timer);
      if (msg.error && typeof msg.error === 'object') {
        const errObj = msg.error as { code?: number; message?: string };
        pending.reject(new Error(`ACP error ${errObj.code ?? ''}: ${errObj.message ?? 'unknown'}`));
      } else {
        pending.resolve(msg.result);
      }
    }
  }

  private handleSessionUpdate(params: Record<string, unknown> | undefined): void {
    if (!params) return;
    const sessionId = typeof params.sessionId === 'string' ? params.sessionId : '';
    const update = (params.update ?? {}) as Record<string, unknown>;
    const turn = this.activeTurnBySession.get(sessionId);
    if (!turn) return;

    const kind = update.sessionUpdate;
    if (kind === 'agent_message_chunk') {
      const content = update.content as { type?: string; text?: string } | undefined;
      if (content?.type === 'text' && typeof content.text === 'string') {
        turn.text += content.text;
        turn.handlers.onChunk?.(content.text, turn.text);
      }
    } else if (kind === 'tool_call' || kind === 'tool_call_update') {
      const toolId = String(update.toolCallId ?? crypto.randomUUID());
      const rawStatus = String(update.status ?? 'in_progress');
      const status: ToolEventSummary['status'] =
        rawStatus === 'completed'
          ? 'completed'
          : rawStatus === 'failed' || rawStatus === 'error'
            ? 'failed'
            : 'running';
      const rawTitle = String(update.title ?? update.name ?? '工具调用');
      const rawKind = typeof update.kind === 'string' ? update.kind : undefined;
      const label = humanizeToolLabel(rawTitle, rawKind);
      turn.handlers.onToolEvent?.({
        id: toolId,
        name: label,
        status,
        label,
        updatedAt: new Date().toISOString(),
      });
    }
  }

  private pickOption(
    options: PermissionOption[],
    preferredKinds: string[]
  ): PermissionOption | undefined {
    for (const kind of preferredKinds) {
      const found = options.find((o) => o.kind === kind);
      if (found) return found;
    }
    return undefined;
  }

  private async handleServerRequest(
    rpcId: string | number,
    method: string,
    rawParams: unknown
  ): Promise<void> {
    const safeReply = (payload: unknown): void => {
      if (!this.proc || !this.proc.stdin.writable) return;
      try {
        this.sendRaw(payload);
      } catch {
        // Ignore if child exited concurrently while resolving permission
      }
    };

    try {
      if (method !== 'session/request_permission') {
        safeReply({
          jsonrpc: '2.0',
          id: rpcId,
          error: { code: -32601, message: `Unsupported client method: ${method}` },
        });
        return;
      }

      const params = (rawParams ?? {}) as RawPermissionParams;
      const options = params.options ?? [];
      const sessionId = params.sessionId ?? '';
      const allowedWriteDirs = await this.getAllowedWriteDirs();

      const policy = evaluatePermissionPolicy(params, {
        vaultRoot: this.vaultRoot,
        allowedWriteDirs,
      });

      if (policy.action === 'allow') {
        const allowOpt = this.pickOption(options, ['allow_once', 'allow_always']) ?? options[0];
        const outcome = allowOpt
          ? { outcome: 'selected' as const, optionId: allowOpt.optionId }
          : { outcome: 'cancelled' as const };
        safeReply({
          jsonrpc: '2.0',
          id: rpcId,
          result: { outcome },
        });
        return;
      }

      // Forward to frontend via WS and await user confirmation (with deny timeout fallback)
      const requestId = `perm_${crypto.randomBytes(8).toString('hex')}`;
      const roomKey = this.resolveRoomKeyForSession(sessionId) ?? 'global';
      const event: PermissionRequestEvent = {
        requestId,
        roomKey,
        sessionId,
        toolName: policy.toolName,
        title: policy.title,
        description: policy.description,
        command: policy.command,
        targetPath: policy.targetPath,
        options,
        createdAt: new Date().toISOString(),
      };

      const result = await new Promise<{
        outcome: { outcome: 'selected'; optionId: string } | { outcome: 'cancelled' };
      }>((resolve) => {
        const timer = setTimeout(() => {
          this.pendingPermissions.delete(requestId);
          const rejectOpt = this.pickOption(options, ['reject_once', 'reject_always']);
          this.onPermissionResolved?.(roomKey, requestId, 'timeout_rejected');
          resolve({
            outcome: rejectOpt
              ? { outcome: 'selected', optionId: rejectOpt.optionId }
              : { outcome: 'cancelled' },
          });
        }, this.permissionTimeoutMs);

        this.pendingPermissions.set(requestId, { event, resolve, timer });
        this.onPermissionRequest(event);
      });

      safeReply({
        jsonrpc: '2.0',
        id: rpcId,
        result,
      });
    } catch {
      safeReply({
        jsonrpc: '2.0',
        id: rpcId,
        result: { outcome: { outcome: 'cancelled' } },
      });
    }
  }

  resolvePermission(requestId: string, req: PermissionResolveRequest): boolean {
    const entry = this.pendingPermissions.get(requestId);
    if (!entry) return false;
    this.pendingPermissions.delete(requestId);
    clearTimeout(entry.timer);

    const options = entry.event.options;
    let chosen: PermissionOption | undefined;
    if (req.optionId) {
      chosen = options.find((o) => o.optionId === req.optionId);
    }
    if (!chosen) {
      if (req.decision === 'allow_always') {
        chosen = this.pickOption(options, ['allow_always', 'allow_once']);
      } else if (req.decision === 'allow_once') {
        chosen = this.pickOption(options, ['allow_once', 'allow_always']);
      } else {
        chosen = this.pickOption(options, ['reject_once', 'reject_always']);
      }
    }

    this.onPermissionResolved?.(entry.event.roomKey, requestId, req.decision);
    entry.resolve({
      outcome: chosen
        ? { outcome: 'selected', optionId: chosen.optionId }
        : { outcome: 'cancelled' },
    });
    return true;
  }

  private buildMcpServers(): Array<{ type: 'http'; name: string; url: string; headers: [] }> {
    return [{ type: 'http', name: 'studio', url: this.getMcpUrl(), headers: [] }];
  }

  async ensureSession(existingSessionId: string | null): Promise<string> {
    await this.ensureStarted();

    if (existingSessionId && this.loadedSessions.has(existingSessionId)) {
      return existingSessionId;
    }

    if (existingSessionId) {
      try {
        const res = (await this.sendRequest('session/resume', {
          sessionId: existingSessionId,
          cwd: this.vaultRoot,
          mcpServers: this.buildMcpServers(),
        })) as { configOptions?: AcpConfigOption[] };
        this.loadedSessions.add(existingSessionId);
        if (Array.isArray(res?.configOptions)) {
          this.sessionConfigs.set(existingSessionId, res.configOptions);
        }
        return existingSessionId;
      } catch {
        // Fallback to creating a fresh session if resume fails
      }
    }

    const res = (await this.sendRequest('session/new', {
      cwd: this.vaultRoot,
      mcpServers: this.buildMcpServers(),
    })) as { sessionId: string; configOptions?: AcpConfigOption[] };

    if (!res?.sessionId) {
      throw new Error('ACP session/new returned no sessionId');
    }
    this.loadedSessions.add(res.sessionId);
    if (Array.isArray(res.configOptions)) {
      this.sessionConfigs.set(res.sessionId, res.configOptions);
    }
    return res.sessionId;
  }

  private async switchToFastModel(
    sessionId: string
  ): Promise<Array<{ configId: string; value: string }>> {
    const opts = this.sessionConfigs.get(sessionId) ?? [];
    const restoreList: Array<{ configId: string; value: string }> = [];

    const modelOpt = opts.find((o) => o.id === 'model');
    if (modelOpt?.options && modelOpt.currentValue) {
      const fastChoice = modelOpt.options.find((c) => {
        const v = `${c.value} ${c.name ?? ''}`.toLowerCase();
        return v.includes('helium') || v.includes('flash');
      });
      if (fastChoice && fastChoice.value !== modelOpt.currentValue) {
        try {
          await this.sendRequest('session/set_config_option', {
            sessionId,
            configId: 'model',
            value: fastChoice.value,
          });
          restoreList.push({ configId: 'model', value: modelOpt.currentValue });
        } catch {
          // Non-fatal: continue with current model
        }
      }
    }

    const effortOpt = opts.find((o) =>
      ['effort', 'reasoning_effort', 'thinking_level', 'thinking'].includes(o.id.toLowerCase())
    );
    if (effortOpt?.options && effortOpt.currentValue) {
      const lowChoice = effortOpt.options.find((c) => {
        const v = `${c.value} ${c.name ?? ''}`.toLowerCase();
        return v === 'low' || v.includes('low') || v === 'minimal';
      });
      if (lowChoice && lowChoice.value !== effortOpt.currentValue) {
        try {
          await this.sendRequest('session/set_config_option', {
            sessionId,
            configId: effortOpt.id,
            value: lowChoice.value,
          });
          restoreList.push({ configId: effortOpt.id, value: effortOpt.currentValue });
        } catch {
          // Non-fatal
        }
      }
    }

    return restoreList;
  }

  private async restoreModelConfigs(
    sessionId: string,
    restoreList: Array<{ configId: string; value: string }>
  ): Promise<void> {
    for (const item of restoreList) {
      try {
        await this.sendRequest('session/set_config_option', {
          sessionId,
          configId: item.configId,
          value: item.value,
        });
      } catch {
        // best-effort restore
      }
    }
  }

  async runPrompt(options: {
    sessionId: string;
    roomKey: string;
    turnId: string;
    blocks: AcpContentBlock[];
    fastLowEffort?: boolean;
    silent?: boolean;
    handlers?: AcpTurnHandlers;
  }): Promise<AcpPromptResult> {
    await this.ensureStarted();
    const { sessionId, roomKey, turnId, blocks, fastLowEffort, silent, handlers } = options;

    this.busyRooms.add(roomKey);
    const turnState: ActiveTurnState = {
      turnId,
      sessionId,
      text: '',
      handlers: handlers ?? {},
      silent: Boolean(silent),
    };
    this.activeTurnBySession.set(sessionId, turnState);

    let restoreList: Array<{ configId: string; value: string }> = [];
    try {
      if (fastLowEffort) {
        restoreList = await this.switchToFastModel(sessionId);
      }

      const res = (await this.sendRequest(
        'session/prompt',
        {
          sessionId,
          prompt: blocks,
        },
        300_000
      )) as { stopReason?: string };

      return {
        stopReason: res?.stopReason ?? 'end_turn',
        text: turnState.text,
      };
    } finally {
      this.activeTurnBySession.delete(sessionId);
      if (restoreList.length > 0 && this.isConnected()) {
        await this.restoreModelConfigs(sessionId, restoreList);
      }
      this.busyRooms.delete(roomKey);
    }
  }

  async cancelSession(sessionId: string): Promise<void> {
    if (!this.isConnected()) return;
    try {
      this.sendRaw({
        jsonrpc: '2.0',
        method: 'session/cancel',
        params: { sessionId },
      });
    } catch {
      // ignore if process already gone
    }
  }

  async shutdown(): Promise<void> {
    const child = this.proc;
    this.cleanupProcessState(new Error('Studio server shutting down'));
    if (!child) return;
    try {
      child.stdin.end();
    } catch {
      // ignore
    }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
        resolve();
      }, 3000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
}
