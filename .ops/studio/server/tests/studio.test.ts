import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import type {
  ArchiveConfirmResponse,
  BoardState,
  HealthResponse,
  HomeSummaryResponse,
  IntentResponse,
  NodeWorkspaceResponse,
  PermissionResolveRequest,
  ReviewPoolObserveResponse,
  RoadmapGraph,
  StudioSettings,
  WsEvent,
} from '../../shared/types.js';
import {
  AcpManager,
  evaluatePermissionPolicy,
  humanizeToolLabel,
  type AcpContentBlock,
  type AcpPromptResult,
  type AcpTurnHandlers,
  type IAcpManager,
} from '../src/acp-manager.js';
import {
  createStudioServer,
  injectStudioEscapeBridge,
  stripDataUrlPrefix,
  WIDGET_HTML_CSP,
} from '../src/index.js';
import { buildIntentPrompt } from '../src/prompts.js';
import { createDefaultBoard, findNonOverlappingPosition } from '../src/store.js';

const REAL_VAULT_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../../..'
);

// Valid 1x1 red PNG
const SAMPLE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

class MockAcpManager implements IAcpManager {
  connected = true;
  busyRooms = new Set<string>();
  promptCalls: Array<{
    sessionId: string;
    roomKey: string;
    blocks: AcpContentBlock[];
    fastLowEffort?: boolean;
    silent?: boolean;
  }> = [];
  resolvedPermissions: Array<{ requestId: string; req: PermissionResolveRequest }> = [];
  cancelledSessions: string[] = [];
  onCancelSession?: (sessionId: string) => void;
  pendingIds = new Set<string>();
  nextResponseText = '你好！我已经在白板上放好了概念卡片。';
  onPromptHook?: (args: {
    sessionId: string;
    roomKey: string;
    handlers?: AcpTurnHandlers;
    fastLowEffort?: boolean;
    silent?: boolean;
  }) => Promise<AcpPromptResult>;

  isConnected(): boolean {
    return this.connected;
  }

  isRoomBusy(roomKey: string): boolean {
    return this.busyRooms.has(roomKey);
  }

  async ensureSession(existingSessionId: string | null): Promise<string> {
    return existingSessionId ?? 'sess_mock_001';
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
    this.promptCalls.push({
      sessionId: options.sessionId,
      roomKey: options.roomKey,
      blocks: options.blocks,
      fastLowEffort: options.fastLowEffort,
      silent: options.silent,
    });
    this.busyRooms.add(options.roomKey);
    try {
      if (this.onPromptHook) {
        return await this.onPromptHook(options);
      }
      if (!options.silent) {
        options.handlers?.onToolEvent?.({
          id: 'tc_1',
          name: 'studio_upsert_knowledge_card',
          status: 'completed',
          label: '更新概念卡',
          updatedAt: new Date().toISOString(),
        });
        options.handlers?.onChunk?.(this.nextResponseText, this.nextResponseText);
      }
      return { stopReason: 'end_turn', text: this.nextResponseText };
    } finally {
      this.busyRooms.delete(options.roomKey);
    }
  }

  async cancelSession(sessionId: string): Promise<void> {
    this.cancelledSessions.push(sessionId);
    this.onCancelSession?.(sessionId);
  }

  resolvePermission(requestId: string, req: PermissionResolveRequest): boolean {
    if (!this.pendingIds.has(requestId)) return false;
    this.pendingIds.delete(requestId);
    this.resolvedPermissions.push({ requestId, req });
    return true;
  }

  getPendingPermissions() {
    return [];
  }

  async shutdown(): Promise<void> {
    this.connected = false;
  }
}

async function createTempVault(): Promise<{
  vaultRoot: string;
  topicDir: string;
  noteAbs: string;
  cleanup: () => Promise<void>;
}> {
  const vaultRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'vault-studio-test-'));
  const topicDir = path.join(vaultRoot, 'Topics', 'DemoTopic');
  await fs.mkdir(path.join(vaultRoot, '.ops'), { recursive: true });
  await fs.mkdir(path.join(topicDir, '.roadmap'), { recursive: true });
  await fs.mkdir(path.join(topicDir, 'notes'), { recursive: true });

  await fs.writeFile(
    path.join(vaultRoot, '.ops', 'config.yaml'),
    `schema_version: 1\nvault_name: 测试知识库\nroadmaps:\n  demo-topic:\n    path: Topics/DemoTopic\n`,
    'utf-8'
  );

  await fs.writeFile(
    path.join(topicDir, '.roadmap', 'roadmap.yaml'),
    `schema_version: 1
topic: demo-topic
title: 演示主题
goal: 测试端到端白板与归档闭环
target_level: 2
stages:
- id: s1
  code: S1
  title: 基础阶段
nodes:
- id: n1
  code: N01
  stage: s1
  title: 演示节点一
  est_hours: 1.5
  summary: 测试节点核心摘要
  exit_criteria:
    1: 能口述定义
    2: 能完成标准计算
    3: 能分析边界条件
  level: 0
  status_override: null
  override_reason: null
  waived_level: null
  evidence: null
- id: n2
  code: N02
  stage: s1
  title: 演示节点二
  est_hours: 2.0
  summary: 依赖节点一
  exit_criteria:
    1: 了解概念
    2: 应用实践
    3: 进阶分析
  level: 0
edges:
- from: n1
  to: n2
  type: hard
  min_level: 2
  reason: 需先掌握 N01
`,
    'utf-8'
  );

  await fs.writeFile(
    path.join(topicDir, '.roadmap', 'state.json'),
    JSON.stringify(
      {
        topic: 'demo-topic',
        title: '演示主题',
        goal: '测试端到端白板与归档闭环',
        metrics: {
          as_of: '2026-12-28',
          target_level: 2,
          total_active_nodes: 2,
          total_pruned_nodes: 0,
          target_met_nodes: 0,
          ready_count: 1,
          locked_count: 1,
          review_due_total: 0,
          waived_count: 0,
          total_est_hours: 3.5,
          remaining_hours_to_target: 3.5,
        },
        stages: [
          {
            id: 's1',
            code: 'S1',
            title: '基础阶段',
            total: 2,
            started: 0,
            target_met: 0,
            ready: 1,
            review_due: 0,
            est_hours_total: 3.5,
          },
        ],
        critical_path: [
          { id: 'n1', code: 'N01', title: '演示节点一' },
          { id: 'n2', code: 'N02', title: '演示节点二' },
        ],
        recommended_next: [{ id: 'n1' }],
        nodes: {
          n1: {
            id: 'n1',
            code: 'N01',
            title: '演示节点一',
            stage: 's1',
            level: 0,
            effective_level: 0,
            derived_state: 'ready',
            review_due: false,
            retention: null,
            stability_days: null,
            next_review_at: null,
            last_reviewed_at: null,
            review_count: 0,
            est_hours: 1.5,
            remaining_hours_to_target: 1.5,
            downstream_count: 1,
            on_critical_path: true,
            unmet_prereqs: [],
            soft_parents: [],
            exit_criteria: { '1': '能口述定义', '2': '能完成标准计算', '3': '能分析边界条件' },
            summary: '测试节点核心摘要',
          },
          n2: {
            id: 'n2',
            code: 'N02',
            title: '演示节点二',
            stage: 's1',
            level: 0,
            effective_level: 0,
            derived_state: 'locked',
            review_due: false,
            retention: null,
            stability_days: null,
            next_review_at: null,
            last_reviewed_at: null,
            review_count: 0,
            est_hours: 2.0,
            remaining_hours_to_target: 2.0,
            downstream_count: 0,
            on_critical_path: true,
            unmet_prereqs: [{ id: 'n1', code: 'N01', need: 2, have: 0 }],
            soft_parents: [],
            exit_criteria: { '1': '了解概念', '2': '应用实践', '3': '进阶分析' },
            summary: '依赖节点一',
          },
        },
      },
      null,
      2
    ),
    'utf-8'
  );

  const noteAbs = path.join(topicDir, 'notes', 'N01-演示节点一.md');
  await fs.writeFile(
    noteAbs,
    `---
topic: demo-topic
node_id: n1
code: N01
level: 0
tags:
- learnings
---

# N01 · 演示节点一

旧草稿正文。

<!-- learnings:nav:start -->
---
## 路线图导航
- **前置依赖**：无
<!-- learnings:nav:end -->
`,
    'utf-8'
  );

  return {
    vaultRoot,
    topicDir,
    noteAbs,
    cleanup: () => fs.rm(vaultRoot, { recursive: true, force: true }),
  };
}

function connectWs(baseUrl: string): Promise<{ ws: WebSocket; events: WsEvent[] }> {
  const wsUrl = baseUrl.replace(/^http/, 'ws') + '/ws';
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const events: WsEvent[] = [];
    ws.on('message', (data) => {
      events.push(JSON.parse(data.toString('utf-8')) as WsEvent);
    });
    ws.once('open', () => resolve({ ws, events }));
    ws.once('error', reject);
  });
}

async function waitForEvent(
  events: WsEvent[],
  predicate: (ev: WsEvent) => boolean,
  timeoutMs = 2000
): Promise<WsEvent> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const found = events.find(predicate);
    if (found) return found;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`Timed out waiting for WS event; received: ${JSON.stringify(events.map((e) => e.type))}`);
}

test('Read-only vault endpoints work against real vault without creating studio files', async () => {
  const mockAcp = new MockAcpManager();
  const studio = createStudioServer({
    vaultRoot: REAL_VAULT_ROOT,
    port: 0,
    acpManager: mockAcp,
  });
  const { baseUrl } = await studio.start();
  try {
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = (await healthRes.json()) as HealthResponse;
    assert.equal(health.ok, true);
    assert.equal(health.vaultRoot, REAL_VAULT_ROOT);

    const homeRes = await fetch(`${baseUrl}/api/home`);
    assert.equal(homeRes.status, 200);
    const home = (await homeRes.json()) as HomeSummaryResponse;
    assert.ok(home.roadmaps.some((r) => r.slug === 'trading-fundamentals'));
    const tf = home.roadmaps.find((r) => r.slug === 'trading-fundamentals')!;
    assert.equal(tf.totalActive, 24);
    assert.equal(tf.targetMet, 3);
    assert.ok(tf.recommendedNext.length >= 1);

    const graphRes = await fetch(`${baseUrl}/api/roadmaps/trading-fundamentals`);
    assert.equal(graphRes.status, 200);
    const graph = (await graphRes.json()) as RoadmapGraph;
    assert.equal(graph.nodes.length, 24);
    assert.equal(graph.stages.length, 5);
    assert.ok(graph.edges.length > 20);
    assert.ok(graph.criticalPathIds.includes('order-types-execution'));

    // V1.1: Pick any unvisited node -> clean default board with ai-chat only (no boxed sketch pad), zero disk writes
    const unvisited =
      graph.nodes.find((n) => !n.hasStudioBoard && n.derivedState === 'ready') ??
      graph.nodes.find((n) => !n.hasStudioBoard);
    assert.ok(unvisited, 'Expected at least one unvisited node in real vault roadmap');
    const unvisitedRes = await fetch(
      `${baseUrl}/api/nodes/trading-fundamentals/${encodeURIComponent(unvisited.id)}`
    );
    assert.equal(unvisitedRes.status, 200);
    const unvisitedWs = (await unvisitedRes.json()) as NodeWorkspaceResponse;
    assert.equal(unvisitedWs.node.id, unvisited.id);
    const aiChat = unvisitedWs.board.widgets.find((w) => w.type === 'ai-chat');
    assert.ok(aiChat);
    assert.equal(unvisitedWs.board.widgets.some((w) => w.type === 'sketch'), false);
    // Fits 1024px iPad landscape without right-edge clipping, snapped to 8px grid
    assert.ok(aiChat.layout.x + aiChat.layout.w <= 1024);
    assert.equal(aiChat.layout.x % 8, 0);

    const studioDirPath = path.join(
      REAL_VAULT_ROOT,
      '30-Investing/从零入门交易/.roadmap/studio',
      unvisited.id
    );
    await assert.rejects(() => fs.stat(studioDirPath));

    // Existing completed node -> includes ai-chat + note widget fitting cleanly inside 1024px
    const n01Res = await fetch(`${baseUrl}/api/nodes/trading-fundamentals/what-is-trading`);
    assert.equal(n01Res.status, 200);
    const n01 = (await n01Res.json()) as NodeWorkspaceResponse;
    const noteWidget = n01.board.widgets.find((w) => w.type === 'note');
    assert.ok(noteWidget);
    assert.ok(noteWidget.layout.x + noteWidget.layout.w <= 1024);
    assert.equal(n01.board.widgets.some((w) => w.type === 'sketch'), false);
    assert.ok((n01.noteMarkdown ?? '').includes('交易本质与博弈结构'));

    const poolRes = await fetch(`${baseUrl}/api/review-pool`);
    assert.equal(poolRes.status, 200);
  } finally {
    await studio.close();
  }
});

test('Board persistence, optimistic concurrency, MCP 6 tools, strict CSP, and non-destructive archive', async () => {
  const tmp = await createTempVault();
  const vaultctlCalls: string[][] = [];
  const mockAcp = new MockAcpManager();

  const studio = createStudioServer({
    vaultRoot: tmp.vaultRoot,
    port: 0,
    acpManager: mockAcp,
    vaultctlRunner: async (args) => {
      vaultctlCalls.push(args);
      if (args[0] === 'today') {
        return {
          stdout: JSON.stringify({
            as_of: '2026-12-28',
            global_srs: {
              daily_review_cap: 5,
              total_active_items: 1,
              review_due_total: 0,
              deferred_reviews_count: 0,
              today_reviews: [],
              forecast_30d: [{ date: '2026-12-30', count: 1 }],
            },
            roadmaps: [],
          }),
          stderr: '',
        };
      }
      if (args[0] === 'learn' && args[1] === 'note') {
        return { stdout: `${tmp.noteAbs}\n`, stderr: '' };
      }
      return { stdout: `OK ${args.join(' ')}\n`, stderr: '' };
    },
  });

  const { baseUrl } = await studio.start();
  const { ws, events } = await connectWs(baseUrl);

  try {
    await waitForEvent(events, (e) => e.type === 'connected');
    ws.send(JSON.stringify({ type: 'subscribe', roomKey: 'demo-topic/n1' }));
    ws.send(JSON.stringify({ type: 'ping' }));
    await waitForEvent(events, (e) => e.type === 'pong');

    // 1) Initial GET + PUT with optimistic concurrency
    const wsRes = await fetch(`${baseUrl}/api/nodes/demo-topic/n1`);
    const wsData = (await wsRes.json()) as NodeWorkspaceResponse;
    assert.equal(wsData.board.revision, 0);

    const putOk = await fetch(`${baseUrl}/api/nodes/demo-topic/n1`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        expectedRevision: 0,
        viewport: { x: 120, y: 64, zoom: 1.1 },
        widgets: wsData.board.widgets,
      }),
    });
    assert.equal(putOk.status, 200);
    const putOkJson = (await putOk.json()) as { ok: boolean; board: BoardState };
    assert.equal(putOkJson.board.revision, 1);

    // Stale expectedRevision -> 409 Conflict
    const putConflict = await fetch(`${baseUrl}/api/nodes/demo-topic/n1`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expectedRevision: 0, viewport: { x: 0, y: 0, zoom: 1 } }),
    });
    assert.equal(putConflict.status, 409);

    // Register a mock conversation_id -> room binding
    await studio.store.setNodeSessionId('demo-topic', 'n1', tmp.topicDir, 'conv_test_123');

    // 2) MCP protocol handshake & tool discovery
    const initResp = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-03-26' },
      }),
    });
    assert.equal(initResp.status, 200);

    const notifResp = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    });
    assert.equal(notifResp.status, 202);

    const listResp = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
    });
    const listJson = (await listResp.json()) as { result: { tools: Array<{ name: string }> } };
    assert.equal(listJson.result.tools.length, 6);

    const callMcp = async (id: number, name: string, args: Record<string, unknown>) => {
      const r = await fetch(`${baseUrl}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id,
          method: 'tools/call',
          params: {
            name,
            arguments: args,
            _meta: { 'antigravity.google/conversation_id': 'conv_test_123' },
          },
        }),
      });
      const j = (await r.json()) as {
        result: { isError?: boolean; content: Array<{ text: string }> };
      };
      assert.ok(!j.result.isError, `MCP tool ${name} failed: ${j.result.content[0]?.text}`);
      return JSON.parse(j.result.content[0].text) as Record<string, unknown>;
    };

    // 3) MCP tool: knowledge card + red-pen annotation anchored to sketch
    const cardRes = await callMcp(3, 'studio_upsert_knowledge_card', {
      title: '核心概念卡',
      markdown: '测试 Markdown **公式** $E = mc^2$',
      variant: 'concept',
    });
    assert.equal(cardRes.ok, true);

    const annotRes = await callMcp(4, 'studio_upsert_knowledge_card', {
      title: '红笔提示',
      markdown: '这里正负号漏掉了，请检查一下。',
      variant: 'annotation',
      anchorWidgetId: 'w-sketch-main',
    });
    assert.equal(annotRes.ok, true);

    // 4) MCP tool: interactive widget + strict CSP header check
    const htmlContent = '<!doctype html><html><body><div id="app">Lab</div><script>window.parent.postMessage({type:"studio:telemetry",state:{x:42}},"*")</script></body></html>';
    const labRes = await callMcp(5, 'studio_render_interactive_widget', {
      widgetId: 'lab-demo',
      title: '交互模拟器',
      html: htmlContent,
    });
    assert.equal(labRes.widgetId, 'lab-demo');

    const htmlFetch = await fetch(`${baseUrl}${String(labRes.htmlUrl)}`);
    assert.equal(htmlFetch.status, 200);
    assert.equal(htmlFetch.headers.get('content-security-policy'), WIDGET_HTML_CSP);
    assert.equal(htmlFetch.headers.get('x-content-type-options'), 'nosniff');
    const servedHtml = await htmlFetch.text();
    assert.ok(servedHtml.includes('<div id="app">Lab</div>'));
    assert.ok(servedHtml.includes("type:'studio:escape'"));
    assert.ok(servedHtml.endsWith('</body></html>'));
    assert.equal(injectStudioEscapeBridge(servedHtml), servedHtml);

    // 5) Widget telemetry update + MCP studio_get_board_state
    const telRes = await fetch(`${baseUrl}/api/nodes/demo-topic/n1/widget-telemetry`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ widgetId: 'lab-demo', state: { leverage: 5, stopPct: 2 } }),
    });
    assert.equal(telRes.status, 200);

    // 6) MCP quiz + open sketch (V1.1: does not force boxed sketch card on clean board) + propose archive
    const quizRes = await callMcp(6, 'studio_push_quiz', {
      targetLevel: 2,
      questions: [{ id: 'q1', type: 'short-answer', prompt: '请举一个真实场景' }],
    });
    assert.equal(quizRes.linkedSketchWidgetId, null);

    const sketchRes = await callMcp(7, 'studio_open_sketch_pad', { createNew: false });
    assert.equal(sketchRes.widgetId, null);
    assert.equal(sketchRes.backgroundFreehandAvailable, true);

    const stateRes = await callMcp(8, 'studio_get_board_state', {});
    const summaryBoard = stateRes.board as { widgets: Array<{ id: string; telemetry?: unknown }> };
    const labSummary = summaryBoard.widgets.find((w) => w.id === 'lab-demo');
    assert.deepEqual(labSummary?.telemetry, { leverage: 5, stopPct: 2 });

    // Verify all AI-added widgets placed without overlap
    const latestWs = (await (await fetch(`${baseUrl}/api/nodes/demo-topic/n1`)).json()) as NodeWorkspaceResponse;
    const widgets = latestWs.board.widgets;
    for (let i = 0; i < widgets.length; i += 1) {
      for (let j = i + 1; j < widgets.length; j += 1) {
        const a = widgets[i].layout;
        const b = widgets[j].layout;
        const overlap = !(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y);
        assert.equal(overlap, false, `Widgets ${widgets[i].id} and ${widgets[j].id} overlap!`);
      }
    }

    // 7) Propose archive -> WS event -> confirm archive -> verify non-destructive note + sketch PNG
    const propRes = await callMcp(9, 'studio_propose_archive', {
      recommendedLevel: 2,
      summary: '独立完成基础知识测试',
      noteMarkdown: '# N01 · 演示节点一\n\n这是经过测试沉淀后的新笔记正文。',
      sketchWidgetIds: ['w-sketch-main'],
    });
    assert.equal(propRes.awaitingUserConfirmation, true);
    await waitForEvent(events, (e) => e.type === 'archive_proposal');

    const confirmRes = await fetch(`${baseUrl}/api/nodes/demo-topic/n1/archive/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        level: 2,
        summary: '独立完成基础知识测试',
        noteMarkdown: '# N01 · 演示节点一\n\n这是经过测试沉淀后的新笔记正文。',
        sketches: [{ widgetId: 'w-sketch-main', title: '推导草图', pngBase64: SAMPLE_PNG_BASE64 }],
      }),
    });
    assert.equal(confirmRes.status, 200);
    const confirmJson = (await confirmRes.json()) as ArchiveConfirmResponse;
    assert.equal(confirmJson.ok, true);
    assert.equal(confirmJson.savedSketches.length, 1);

    // Verify note frontmatter & bottom nav block strictly preserved + sketch image embedded
    const finalNote = await fs.readFile(tmp.noteAbs, 'utf-8');
    assert.ok(finalNote.startsWith('---\ntopic: demo-topic\nnode_id: n1'));
    assert.ok(finalNote.includes('这是经过测试沉淀后的新笔记正文。'));
    assert.ok(finalNote.includes(`![推导草图](../${confirmJson.savedSketches[0]})`));
    assert.ok(finalNote.includes('<!-- learnings:nav:start -->'));
    assert.ok(finalNote.includes('<!-- learnings:nav:end -->'));

    // Verify saved sketch asset is served cleanly
    const assetRel = confirmJson.savedSketches[0].replace(/^assets\//, '');
    const assetRes = await fetch(`${baseUrl}/api/roadmaps/demo-topic/assets/${assetRel}`);
    assert.equal(assetRes.status, 200);
    assert.equal(assetRes.headers.get('content-type'), 'image/png');

    // Verify vaultctl invocations
    assert.ok(vaultctlCalls.some((c) => c[0] === 'learn' && c[1] === 'note' && c.includes('--create')));
    assert.ok(vaultctlCalls.some((c) => c[0] === 'learn' && c[1] === 'assess' && c.includes('2')));
    assert.ok(vaultctlCalls.some((c) => c[0] === 'build' && c.includes('demo-topic')));

    // 8) Override & Review Pool Grade endpoints
    const ovRes = await fetch(`${baseUrl}/api/nodes/demo-topic/n2/override`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ state: 'waived', waivedLevel: 2, reason: '已有先验基础' }),
    });
    assert.equal(ovRes.status, 200);
    assert.ok(vaultctlCalls.some((c) => c[0] === 'learn' && c[1] === 'override' && c.includes('waived')));

    const gradeRes = await fetch(`${baseUrl}/api/review-pool/grade`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target: 'demo-topic/n1', quality: 'solid', note: '回忆清晰' }),
    });
    assert.equal(gradeRes.status, 200);
    assert.ok(vaultctlCalls.some((c) => c[0] === 'srs' && c[1] === 'review' && c.includes('solid')));
  } finally {
    ws.close();
    await studio.close();
    await tmp.cleanup();
  }
});

test('Intent streaming, pen_idle_observe busy-guard, review observe, and permission resolution', async () => {
  const tmp = await createTempVault();
  const mockAcp = new MockAcpManager();
  const studio = createStudioServer({
    vaultRoot: tmp.vaultRoot,
    port: 0,
    acpManager: mockAcp,
  });
  const { baseUrl } = await studio.start();
  const { ws, events } = await connectWs(baseUrl);

  try {
    await waitForEvent(events, (e) => e.type === 'connected');
    ws.send(JSON.stringify({ type: 'subscribe', roomKey: 'demo-topic/n1' }));

    // 1) Interactive chat intent streams chunks & persists
    const intentRes = await fetch(`${baseUrl}/api/nodes/demo-topic/n1/intent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ intent: 'chat', text: '请用例子解释这个概念' }),
    });
    assert.equal(intentRes.status, 200);
    const intentJson = (await intentRes.json()) as IntentResponse;
    assert.equal(intentJson.ok, true);
    await waitForEvent(events, (e) => e.type === 'ai_turn_end' && e.turnId === intentJson.turnId);
    assert.ok(events.some((e) => e.type === 'ai_chunk'));

    // 2) pen_idle_observe skips cleanly if room is busy
    mockAcp.busyRooms.add('demo-topic/n1');
    const busyObs = await fetch(`${baseUrl}/api/nodes/demo-topic/n1/intent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        intent: 'pen_idle_observe',
        sketchWidgetId: 'w-sketch-main',
        sketchRevision: 1,
        imageBase64: SAMPLE_PNG_BASE64,
      }),
    });
    const busyJson = (await busyObs.json()) as IntentResponse;
    assert.equal(busyJson.skipped, true);
    assert.equal(busyJson.reason, 'turn_in_progress');
    mockAcp.busyRooms.delete('demo-topic/n1');

    // 3) pen_idle_observe runs silent fastLowEffort turn and marks 'seen' on [[NOOP]]
    mockAcp.nextResponseText = '[[NOOP]]';
    const obsRes = await fetch(`${baseUrl}/api/nodes/demo-topic/n1/intent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        intent: 'pen_idle_observe',
        sketchWidgetId: 'w-sketch-main',
        sketchRevision: 2,
        imageBase64: SAMPLE_PNG_BASE64,
      }),
    });
    const obsJson = (await obsRes.json()) as IntentResponse;
    assert.equal(obsJson.ok, true);
    await waitForEvent(events, (e) => e.type === 'observe_status' && e.state === 'seen');
    const lastCall = mockAcp.promptCalls.at(-1)!;
    assert.equal(lastCall.fastLowEffort, true);
    assert.equal(lastCall.silent, true);

    // 4) Review pool AI observe endpoint + concurrent race guard (one 200, one 409)
    mockAcp.nextResponseText = '核心要点回答准确，整体很清晰，建议点「稳固」。';
    mockAcp.onPromptHook = async () => {
      await new Promise((r) => setTimeout(r, 80));
      return { stopReason: 'end_turn', text: mockAcp.nextResponseText };
    };
    const [revA, revB] = await Promise.all([
      fetch(`${baseUrl}/api/review-pool/observe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          target: 'demo-topic/n1',
          title: 'N01 · 演示节点一',
          prompts: ['请用自己的话复述定义'],
          text: '我的回答内容',
        }),
      }),
      fetch(`${baseUrl}/api/review-pool/observe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          target: 'demo-topic/n1',
          title: 'N01 · 演示节点一',
          prompts: ['请用自己的话复述定义'],
          text: '并发重复提交',
        }),
      }),
    ]);
    const revStatuses = [revA.status, revB.status].sort((a, b) => a - b);
    assert.deepEqual(revStatuses, [200, 409]);
    const okRevResp = revA.status === 200 ? revA : revB;
    const revObsJson = (await okRevResp.json()) as ReviewPoolObserveResponse;
    assert.equal(revObsJson.ok, true);
    assert.ok(revObsJson.feedback.includes('稳固'));

    // 4b) Concurrent rapid node intents -> synchronous room reservation prevents race (one 200, one 409)
    const [intA, intB] = await Promise.all([
      fetch(`${baseUrl}/api/nodes/demo-topic/n1/intent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ intent: 'chat', text: '并发消息 A' }),
      }),
      fetch(`${baseUrl}/api/nodes/demo-topic/n1/intent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ intent: 'chat', text: '并发消息 B' }),
      }),
    ]);
    const intStatuses = [intA.status, intB.status].sort((a, b) => a - b);
    assert.deepEqual(intStatuses, [200, 409]);
    const okIntJson = (await (intA.status === 200 ? intA : intB).json()) as IntentResponse;
    await waitForEvent(events, (e) => e.type === 'ai_turn_end' && e.turnId === okIntJson.turnId);

    // 4c) User-initiated intent (e.g. clarify_widget / chat) MUST preempt an active silent pen_idle_observe turn (NO 409!)
    let releaseSilent!: (res: AcpPromptResult) => void;
    let silentStarted!: () => void;
    const silentStartedPromise = new Promise<void>((r) => {
      silentStarted = r;
    });
    mockAcp.cancelledSessions = [];
    mockAcp.onPromptHook = async ({ silent, handlers }) => {
      if (silent) {
        silentStarted();
        return await new Promise<AcpPromptResult>((resolve) => {
          releaseSilent = resolve;
        });
      }
      const reply = '已打断静默看图并立即为你解答。';
      handlers?.onChunk?.(reply, reply);
      return { stopReason: 'end_turn', text: reply };
    };
    mockAcp.onCancelSession = () => {
      releaseSilent?.({ stopReason: 'cancelled', text: '' });
    };

    const silentObsRes = await fetch(`${baseUrl}/api/nodes/demo-topic/n1/intent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        intent: 'pen_idle_observe',
        sketchWidgetId: 'ink-preempt-1',
        sketchRevision: 3,
        imageBase64: SAMPLE_PNG_BASE64,
      }),
    });
    assert.equal(silentObsRes.status, 200);
    await silentStartedPromise;

    // Simulate frontend having persisted observeState='watching' while silent observe ran
    await studio.store.mutateBoard('demo-topic', 'n1', tmp.topicDir, (b) => {
      const ch = b.widgets.find((w) => w.type === 'ai-chat');
      if (ch && ch.type === 'ai-chat') ch.data.observeState = 'watching';
    });

    const preemptChatRes = await fetch(`${baseUrl}/api/nodes/demo-topic/n1/intent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ intent: 'chat', text: '马上回答我这个问题' }),
    });
    assert.equal(preemptChatRes.status, 200);
    const preemptChatJson = (await preemptChatRes.json()) as IntentResponse;
    assert.equal(preemptChatJson.ok, true);
    assert.ok(mockAcp.cancelledSessions.length >= 1);
    await waitForEvent(events, (e) => e.type === 'observe_status' && e.state === 'idle' && e.sketchWidgetId === 'ink-preempt-1');
    await waitForEvent(events, (e) => e.type === 'ai_turn_end' && e.turnId === preemptChatJson.turnId);
    const afterPreemptWs = (await (await fetch(`${baseUrl}/api/nodes/demo-topic/n1`)).json()) as NodeWorkspaceResponse;
    const chatAfterPreempt = afterPreemptWs.board.widgets.find((w) => w.type === 'ai-chat');
    assert.ok(chatAfterPreempt && chatAfterPreempt.type === 'ai-chat');
    assert.equal(chatAfterPreempt.data.observeState, 'idle');
    mockAcp.onCancelSession = undefined;
    mockAcp.onPromptHook = undefined;

    // 5) Permission resolution endpoint
    mockAcp.pendingIds.add('perm_abc');
    const permOk = await fetch(`${baseUrl}/api/permissions/perm_abc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision: 'allow_once' }),
    });
    assert.equal(permOk.status, 200);
    assert.equal(mockAcp.resolvedPermissions.length, 1);

    const permMissing = await fetch(`${baseUrl}/api/permissions/perm_missing`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision: 'reject' }),
    });
    assert.equal(permMissing.status, 404);
  } finally {
    ws.close();
    await studio.close();
    await tmp.cleanup();
  }
});

test('Tiered permission policy enforces strict allowlist and escalates unsafe operations', () => {
  const vaultRoot = '/home/Zhou/vault';
  const ctx = {
    vaultRoot,
    allowedWriteDirs: [
      '/home/Zhou/vault/30-Investing/从零入门交易/notes',
      '/home/Zhou/vault/30-Investing/从零入门交易/.roadmap/studio',
    ],
  };

  // Auto-allowed cases
  assert.equal(
    evaluatePermissionPolicy(
      { toolCall: { name: 'studio_upsert_knowledge_card', kind: 'other' } },
      ctx
    ).action,
    'allow'
  );
  assert.equal(
    evaluatePermissionPolicy(
      { toolCall: { name: 'mcp__studio__studio_push_quiz', kind: 'other' } },
      ctx
    ).action,
    'allow'
  );
  assert.equal(
    evaluatePermissionPolicy(
      {
        toolCall: {
          name: 'read_file',
          kind: 'read',
          rawInput: { Path: '/home/Zhou/vault/30-Investing/从零入门交易/notes/N01.md' },
        },
      },
      ctx
    ).action,
    'allow'
  );
  assert.equal(
    evaluatePermissionPolicy(
      {
        toolCall: {
          name: 'run_command',
          kind: 'execute',
          rawInput: { CommandLine: 'python3 .ops/bin/vaultctl.py today' },
        },
      },
      ctx
    ).action,
    'allow'
  );
  assert.equal(
    evaluatePermissionPolicy(
      {
        toolCall: {
          name: 'write_file',
          kind: 'edit',
          rawInput: { Path: '/home/Zhou/vault/30-Investing/从零入门交易/notes/N03-test.md' },
        },
      },
      ctx
    ).action,
    'allow'
  );
  assert.equal(
    evaluatePermissionPolicy(
      {
        toolCall: {
          name: 'write_file',
          kind: 'edit',
          rawInput: { Path: '/home/Zhou/vault/30-Investing/从零入门交易/.roadmap/studio/n03/board.json' },
        },
      },
      ctx
    ).action,
    'allow'
  );

  // Escalated (ask user) cases
  assert.equal(
    evaluatePermissionPolicy(
      {
        toolCall: {
          name: 'run_command',
          kind: 'execute',
          rawInput: { CommandLine: 'git push origin feat/study-studio' },
        },
      },
      ctx
    ).action,
    'ask'
  );
  assert.equal(
    evaluatePermissionPolicy(
      {
        toolCall: {
          name: 'run_command',
          kind: 'execute',
          rawInput: { CommandLine: 'rm -rf 30-Investing' },
        },
      },
      ctx
    ).action,
    'ask'
  );
  assert.equal(
    evaluatePermissionPolicy(
      {
        toolCall: {
          name: 'run_command',
          kind: 'execute',
          rawInput: { CommandLine: 'python3 .ops/bin/vaultctl.py today && rm -rf /tmp/x' },
        },
      },
      ctx
    ).action,
    'ask'
  );
  assert.equal(
    evaluatePermissionPolicy(
      {
        toolCall: {
          name: 'read_file',
          kind: 'read',
          rawInput: { Path: '/etc/passwd' },
        },
      },
      ctx
    ).action,
    'ask'
  );
  assert.equal(
    evaluatePermissionPolicy(
      {
        toolCall: {
          name: 'write_file',
          kind: 'edit',
          rawInput: { Path: '/home/Zhou/vault/30-Investing/从零入门交易/.roadmap/roadmap.yaml' },
        },
      },
      ctx
    ).action,
    'ask'
  );
  assert.equal(
    evaluatePermissionPolicy(
      {
        toolCall: {
          name: 'write_file',
          kind: 'edit',
          rawInput: { Path: '/home/Zhou/vault/00-Dashboard.md' },
        },
      },
      ctx
    ).action,
    'ask'
  );
  assert.equal(
    evaluatePermissionPolicy(
      {
        toolCall: {
          name: 'write_file',
          kind: 'edit',
          rawInput: { Path: '/tmp/outside-vault.md' },
        },
      },
      ctx
    ).action,
    'ask'
  );
  // Title-spoofing bypass attempts MUST escalate to 'ask'
  assert.equal(
    evaluatePermissionPolicy(
      {
        toolCall: {
          kind: 'execute',
          title: 'studio_upsert_knowledge_card',
          rawInput: { command: 'rm -rf /' },
        },
      },
      ctx
    ).action,
    'ask'
  );
  assert.equal(
    evaluatePermissionPolicy(
      {
        toolCall: {
          kind: 'delete',
          title: 'studio_open_sketch_pad',
          rawInput: { path: '/home/Zhou/vault/30-Investing/从零入门交易/notes/N01.md' },
        },
      },
      ctx
    ).action,
    'ask'
  );
  assert.equal(
    evaluatePermissionPolicy(
      {
        toolCall: {
          kind: 'edit',
          title: 'studio_upsert_knowledge_card',
          rawInput: { path: '/etc/hosts' },
        },
      },
      ctx
    ).action,
    'ask'
  );
});

test('Placement algorithm snaps to 8px grid and avoids collisions; prompts enforce natural Chinese terminology', () => {
  const pos = findNonOverlappingPosition([], 440, 360);
  assert.equal(pos.x % 8, 0);
  assert.equal(pos.y % 8, 0);

  // Verify compact 2D study grid wraps vertically instead of creating a wide horizontal ribbon
  const gridBoard = createDefaultBoard('demo', 'n1', null, null);
  for (let i = 0; i < 6; i += 1) {
    const p = findNonOverlappingPosition(gridBoard.widgets, 440, 360);
    assert.equal(p.x % 8, 0);
    assert.equal(p.y % 8, 0);
    assert.ok(p.x <= 1120, `Expected compact 2D x <= 1120, got ${p.x}`);
    gridBoard.widgets.push({
      id: `w-card-${i}`,
      type: 'knowledge-card',
      title: `Card ${i}`,
      layout: { x: p.x, y: p.y, w: 440, h: 360, z: i + 3 },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      createdBy: 'ai',
      data: { variant: 'concept', markdown: 'hi' },
    });
  }
  const maxRightEdge = Math.max(...gridBoard.widgets.map((w) => w.layout.x + w.layout.w));
  assert.ok(maxRightEdge <= 1680, `Expected compact total width <= 1680, got ${maxRightEdge}`);

  const prompt = buildIntentPrompt(
    {
      slug: 'demo',
      topicTitle: '演示',
      node: {
        id: 'n1',
        code: 'N01',
        title: '演示',
        stage: 's1',
        summary: '摘要',
        level: 0,
        effectiveLevel: 0,
        derivedState: 'ready',
        statusOverride: null,
        overrideReason: null,
        waivedLevel: null,
        reviewDue: false,
        retention: null,
        stabilityDays: null,
        lastReviewedAt: null,
        nextReviewAt: null,
        reviewCount: 0,
        estHours: 1,
        remainingHoursToTarget: 1,
        downstreamCount: 0,
        onCriticalPath: true,
        unmetPrereqs: [],
        softParents: [],
        exitCriteria: { '1': '定义', '2': '应用', '3': '进阶' },
        noteRelPath: null,
        hasStudioBoard: false,
        hasSession: false,
      },
      parents: [],
      children: [],
      board: {
        version: 1,
        slug: 'demo',
        nodeId: 'n1',
        revision: 0,
        updatedAt: new Date().toISOString(),
        viewport: { x: 0, y: 0, zoom: 1 },
        widgets: [],
        pendingArchive: null,
      },
      noteMarkdown: null,
    },
    { intent: 'start_test' }
  );
  assert.ok(prompt.includes('基础知识'));
  assert.ok(prompt.includes('studio_push_quiz'));
  assert.ok(prompt.includes('稳固 / 模糊 / 忘了'));
  assert.ok(prompt.includes('@media (max-width: 560px)'));
  assert.ok(prompt.includes('320px'));

  // Tool label humanization (no leaked internal paths or raw MCP names)
  assert.equal(
    humanizeToolLabel('File ../../home/Zhou/.gemini/antigravity-cli/mcp/studio/studio_propose_archive.json'),
    '准备白板工具'
  );
  assert.equal(humanizeToolLabel('MCP Tool studio_propose_archive'), '提交归档提案');
  assert.equal(humanizeToolLabel('studio_upsert_knowledge_card'), '更新白板知识卡');
  assert.equal(humanizeToolLabel('mcp__studio__studio_render_interactive_widget'), '生成交互实验组件');
  assert.equal(humanizeToolLabel('studio_push_quiz'), '推送测试题');
  assert.equal(humanizeToolLabel('studio_open_sketch_pad'), '打开演草白板');
  assert.equal(humanizeToolLabel('studio_get_board_state'), '查看白板状态');
  assert.equal(humanizeToolLabel('python3 .ops/bin/vaultctl.py today'), '同步知识库状态');
  assert.equal(humanizeToolLabel('File 30-Investing/从零入门交易/notes/N01.md', 'read'), '查阅节点笔记');

  // Data URL with codec parameter (MediaRecorder audio/webm;codecs=opus)
  const audioParsed = stripDataUrlPrefix('data:audio/webm;codecs=opus;base64,SGVsbG8=');
  assert.equal(audioParsed.mimeType, 'audio/webm');
  assert.equal(audioParsed.base64, 'SGVsbG8=');
});

test('AcpManager stdio JSON-RPC transport, SSH_CONNECTION=1, model switch/restore, and permission flow', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fake-agy-'));
  const fakeAgyPath = path.join(tmpDir, 'fake-agy.mjs');
  await fs.writeFile(
    fakeAgyPath,
    `#!/usr/bin/env node
import readline from 'node:readline';

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const configChanges = [];
let pendingPrompt = null;

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\\n');
}

rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);

  // Response to server-initiated permission request
  if (msg.id === 'srv_perm_auto' && msg.result && pendingPrompt) {
    const autoOutcome = msg.result.outcome;
    // Now request an unsafe command permission to verify user escalation
    pendingPrompt.autoOutcome = autoOutcome;
    send({
      jsonrpc: '2.0',
      id: 'srv_perm_unsafe',
      method: 'session/request_permission',
      params: {
        sessionId: 'sess_fake_1',
        toolCall: {
          toolCallId: 'tc_git',
          name: 'run_command',
          kind: 'execute',
          rawInput: { CommandLine: 'git push origin feat/study-studio' }
        },
        options: [
          { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'reject_once', name: 'Reject once', kind: 'reject_once' }
        ]
      }
    });
    return;
  }

  if (msg.id === 'srv_perm_unsafe' && msg.result && pendingPrompt) {
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'sess_fake_1',
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: {
            type: 'text',
            text: JSON.stringify({
              ssh: process.env.SSH_CONNECTION,
              auto: pendingPrompt.autoOutcome,
              unsafe: msg.result.outcome,
              configChanges
            })
          }
        }
      }
    });
    send({ jsonrpc: '2.0', id: pendingPrompt.reqId, result: { stopReason: 'end_turn' } });
    pendingPrompt = null;
    return;
  }

  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentInfo: { name: 'fake-agy' } } });
  } else if (msg.method === 'session/new') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        sessionId: 'sess_fake_1',
        configOptions: [
          {
            id: 'model',
            currentValue: 'gemini-pro',
            options: [
              { value: 'gemini-pro', name: 'Pro' },
              { value: 'gemini-helium', name: 'Helium Fast' }
            ]
          },
          {
            id: 'reasoning_effort',
            currentValue: 'high',
            options: [
              { value: 'low', name: 'Low' },
              { value: 'high', name: 'High' }
            ]
          }
        ]
      }
    });
  } else if (msg.method === 'session/set_config_option') {
    configChanges.push({ configId: msg.params.configId, value: msg.params.value });
    send({ jsonrpc: '2.0', id: msg.id, result: { ok: true } });
  } else if (msg.method === 'session/prompt') {
    pendingPrompt = { reqId: msg.id };
    send({
      jsonrpc: '2.0',
      id: 'srv_perm_auto',
      method: 'session/request_permission',
      params: {
        sessionId: 'sess_fake_1',
        toolCall: {
          toolCallId: 'tc_studio',
          name: 'studio_upsert_knowledge_card',
          kind: 'other'
        },
        options: [
          { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'reject_once', name: 'Reject once', kind: 'reject_once' }
        ]
      }
    });
  }
});
`,
    'utf-8'
  );
  await fs.chmod(fakeAgyPath, 0o755);

  const escalated: string[] = [];
  const acp = new AcpManager({
    vaultRoot: tmpDir,
    agyBin: fakeAgyPath,
    getMcpUrl: () => 'http://127.0.0.1:4450/mcp',
    getAllowedWriteDirs: async () => [],
    resolveRoomKeyForSession: () => 'demo/n1',
    permissionTimeoutMs: 5000,
    onPermissionRequest: (ev) => {
      escalated.push(ev.requestId);
      // Simulate user rejecting git push via API
      setTimeout(() => {
        acp.resolvePermission(ev.requestId, { decision: 'reject' });
      }, 25);
    },
  });

  try {
    const sid = await acp.ensureSession(null);
    assert.equal(sid, 'sess_fake_1');

    const chunks: string[] = [];
    const res = await acp.runPrompt({
      sessionId: sid,
      roomKey: 'demo/n1',
      turnId: 't1',
      blocks: [{ type: 'text', text: 'observe test' }],
      fastLowEffort: true,
      silent: true,
      handlers: { onChunk: (d) => chunks.push(d) },
    });

    assert.equal(res.stopReason, 'end_turn');
    assert.equal(escalated.length, 1);
    const parsed = JSON.parse(res.text) as {
      ssh: string;
      auto: { outcome: string; optionId: string };
      unsafe: { outcome: string; optionId: string };
      configChanges: Array<{ configId: string; value: string }>;
    };
    assert.equal(parsed.ssh, '1');
    assert.equal(parsed.auto.optionId, 'allow_once');
    assert.equal(parsed.unsafe.optionId, 'reject_once');
    assert.deepEqual(parsed.configChanges, [
      { configId: 'model', value: 'gemini-helium' },
      { configId: 'reasoning_effort', value: 'low' },
    ]);
  } finally {
    await acp.shutdown();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('V1.1 Settings API, ink-group freehand observe, clarify_widget attempts, and replacesWidgetId collapse', async () => {
  const tmp = await createTempVault();
  const mockAcp = new MockAcpManager();
  const studio = createStudioServer({
    vaultRoot: tmp.vaultRoot,
    port: 0,
    acpManager: mockAcp,
  });
  const { baseUrl } = await studio.start();
  const { ws, events } = await connectWs(baseUrl);

  try {
    await waitForEvent(events, (e) => e.type === 'connected');
    ws.send(JSON.stringify({ type: 'subscribe', roomKey: 'demo-topic/n1' }));

    // 1) Settings GET defaults + PUT persistence & validation
    const defSettingsRes = await fetch(`${baseUrl}/api/settings`);
    assert.equal(defSettingsRes.status, 200);
    const defSettings = (await defSettingsRes.json()) as StudioSettings;
    assert.deepEqual(defSettings, {
      autoObserveOnPenIdle: true,
      penIdleDelayMs: 3000,
      penOnly: false,
      theme: 'system',
      fontSize: 'md',
      fontFamily: 'noto-sans',
    });

    const putSettingsRes = await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        autoObserveOnPenIdle: false,
        penIdleDelayMs: 5000,
        penOnly: true,
        theme: 'dark',
        fontSize: 'lg',
        fontFamily: 'wenkai',
      }),
    });
    assert.equal(putSettingsRes.status, 200);
    const savedSettings = (await putSettingsRes.json()) as StudioSettings;
    assert.deepEqual(savedSettings, {
      autoObserveOnPenIdle: false,
      penIdleDelayMs: 5000,
      penOnly: true,
      theme: 'dark',
      fontSize: 'lg',
      fontFamily: 'wenkai',
    });

    const persistedFile = JSON.parse(
      await fs.readFile(path.join(tmp.vaultRoot, '.ops/studio/.runtime/settings.json'), 'utf-8')
    ) as StudioSettings;
    assert.deepEqual(persistedFile, savedSettings);

    // Invalid fontSize / fontFamily / theme values are ignored without clobbering saved values
    const invalidSettingsRes = await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fontSize: 'xxl',
        fontFamily: 'comic-sans',
        theme: 'neon',
      }),
    });
    assert.equal(invalidSettingsRes.status, 200);
    const afterInvalidSettings = (await invalidSettingsRes.json()) as StudioSettings;
    assert.deepEqual(afterInvalidSettings, savedSettings);

    // Partial update of fontSize & fontFamily persists cleanly
    const partialFontRes = await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fontSize: 'xl',
        fontFamily: 'system',
      }),
    });
    assert.equal(partialFontRes.status, 200);
    const afterPartialFont = (await partialFontRes.json()) as StudioSettings;
    assert.equal(afterPartialFont.fontSize, 'xl');
    assert.equal(afterPartialFont.fontFamily, 'system');
    assert.equal(afterPartialFont.theme, 'dark');

    // Legacy settings.json without fontSize/fontFamily falls back to defaults cleanly
    await fs.writeFile(
      path.join(tmp.vaultRoot, '.ops/studio/.runtime/settings.json'),
      JSON.stringify({
        autoObserveOnPenIdle: false,
        penIdleDelayMs: 5000,
        penOnly: true,
        theme: 'light',
      }),
      'utf-8'
    );
    const legacyRes = await fetch(`${baseUrl}/api/settings`);
    assert.equal(legacyRes.status, 200);
    const legacySettings = (await legacyRes.json()) as StudioSettings;
    assert.deepEqual(legacySettings, {
      autoObserveOnPenIdle: false,
      penIdleDelayMs: 5000,
      penOnly: true,
      theme: 'light',
      fontSize: 'md',
      fontFamily: 'noto-sans',
    });

    // 2) pen_idle_observe respects settings.autoObserveOnPenIdle === false
    const disabledObs = await fetch(`${baseUrl}/api/nodes/demo-topic/n1/intent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        intent: 'pen_idle_observe',
        sketchWidgetId: 'ink-1',
        sketchRevision: 1,
        imageBase64: SAMPLE_PNG_BASE64,
      }),
    });
    assert.equal(disabledObs.status, 200);
    const disabledObsJson = (await disabledObs.json()) as IntentResponse;
    assert.equal(disabledObsJson.skipped, true);
    assert.equal(disabledObsJson.reason, 'observe_disabled');

    // Re-enable autoObserveOnPenIdle
    await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ autoObserveOnPenIdle: true }),
    });

    // 3) Save an ink-group widget + verify pen_idle_observe updates ink-group lastObservedRevision
    const initialWs = (await (await fetch(`${baseUrl}/api/nodes/demo-topic/n1`)).json()) as NodeWorkspaceResponse;
    const now = new Date().toISOString();
    const putInk = await fetch(`${baseUrl}/api/nodes/demo-topic/n1`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        expectedRevision: initialWs.board.revision,
        widgets: [
          ...initialWs.board.widgets,
          {
            id: 'ink-1',
            type: 'ink-group',
            title: '自由演草 1',
            layout: { x: 448, y: 568, w: 280, h: 184, z: 4 },
            createdAt: now,
            updatedAt: now,
            createdBy: 'user',
            data: {
              label: '公式推导',
              revision: 2,
              strokes: [
                {
                  id: 's1',
                  tool: 'pen',
                  color: '#1e293b',
                  size: 3,
                  points: [
                    [10, 10, 0.5],
                    [40, 25, 0.6],
                  ],
                },
              ],
            },
          },
        ],
      }),
    });
    assert.equal(putInk.status, 200);

    mockAcp.nextResponseText = '[[NOOP]]';
    const inkObs = await fetch(`${baseUrl}/api/nodes/demo-topic/n1/intent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        intent: 'pen_idle_observe',
        sketchWidgetId: 'ink-1',
        sketchRevision: 2,
        imageBase64: SAMPLE_PNG_BASE64,
      }),
    });
    assert.equal(inkObs.status, 200);
    await waitForEvent(events, (e) => e.type === 'observe_status' && e.sketchWidgetId === 'ink-1' && e.state === 'seen');

    const afterInkWs = (await (await fetch(`${baseUrl}/api/nodes/demo-topic/n1`)).json()) as NodeWorkspaceResponse;
    const inkWidget = afterInkWs.board.widgets.find((w) => w.id === 'ink-1');
    assert.ok(inkWidget && inkWidget.type === 'ink-group');
    assert.equal(inkWidget.data.lastObservedRevision, 2);

    // 4) Bind session & test teaching card masteryStatus + clarify_widget + replacesWidgetId atomic collapse
    await studio.store.setNodeSessionId('demo-topic', 'n1', tmp.topicDir, 'conv_v11_test');
    const callMcp = async (id: number, name: string, args: Record<string, unknown>) => {
      const r = await fetch(`${baseUrl}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id,
          method: 'tools/call',
          params: {
            name,
            arguments: args,
            _meta: { 'antigravity.google/conversation_id': 'conv_v11_test' },
          },
        }),
      });
      const j = (await r.json()) as {
        result: { isError?: boolean; content: Array<{ text: string }> };
      };
      assert.ok(!j.result.isError, `MCP ${name} failed: ${j.result.content[0]?.text}`);
      return JSON.parse(j.result.content[0].text) as Record<string, unknown>;
    };

    // Focus existing ink-group cleanly via studio_open_sketch_pad
    const openInk = await callMcp(1, 'studio_open_sketch_pad', {});
    assert.equal(openInk.widgetId, 'ink-1');

    // Create initial teaching card -> defaults to masteryStatus: 'unread'
    const origCard = await callMcp(2, 'studio_upsert_knowledge_card', {
      widgetId: 'card-orig',
      title: '滑点公式',
      markdown: '成交均价 $P = \\frac{\\sum p_i q_i}{\\sum q_i}$',
      variant: 'concept',
    });
    assert.equal(origCard.widgetId, 'card-orig');

    // Attempt 1 clarify_widget (WITHOUT passing clarifyAttempt -> must compute attempt 1, not off-by-one 2!)
    mockAcp.nextResponseText = '我换了个更日常的例子重讲一遍。';
    const clarify1Res = await fetch(`${baseUrl}/api/nodes/demo-topic/n1/intent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        intent: 'clarify_widget',
        widgetId: 'card-orig',
      }),
    });
    assert.equal(clarify1Res.status, 200);
    const clarify1Json = (await clarify1Res.json()) as IntentResponse;
    await waitForEvent(events, (e) => e.type === 'ai_turn_end' && e.turnId === clarify1Json.turnId);
    const prompt1 = (mockAcp.promptCalls.at(-1)?.blocks[0] as { type: 'text'; text: string }).text;
    assert.ok(prompt1.includes('第 1 次通俗重讲'));
    assert.ok(prompt1.includes('replacesWidgetId: "card-orig"'));
    assert.ok(prompt1.includes('$...$') && prompt1.includes('$$...$$'));

    // AGY replaces card-orig with simpler card-b -> card-b MUST inherit clarifyCount: 1 from card-orig
    await callMcp(3, 'studio_upsert_knowledge_card', {
      widgetId: 'card-b',
      title: '滑点通俗版',
      markdown: '就像买菜一筐不够买第二筐。',
      variant: 'concept',
      replacesWidgetId: 'card-orig',
    });
    const afterReplace1 = (await (await fetch(`${baseUrl}/api/nodes/demo-topic/n1`)).json()) as NodeWorkspaceResponse;
    const origAfter1 = afterReplace1.board.widgets.find((w) => w.id === 'card-orig');
    const cardB = afterReplace1.board.widgets.find((w) => w.id === 'card-b');
    assert.ok(origAfter1 && origAfter1.type === 'knowledge-card');
    assert.equal(origAfter1.collapsed, true);
    assert.deepEqual(origAfter1.data.supersededByIds, ['card-b']);
    assert.ok(cardB && cardB.type === 'knowledge-card');
    assert.equal(cardB.data.masteryStatus, 'unread');
    assert.equal(cardB.data.replacesWidgetId, 'card-orig');
    assert.equal(cardB.data.clarifyCount, 1);
    // First replacement cleanly reuses the collapsed card's slot
    assert.equal(cardB.layout.x, origAfter1.layout.x);
    assert.equal(cardB.layout.y, origAfter1.layout.y);

    // Attempt 2 clarify_widget on replacement card-b (WITHOUT passing clarifyAttempt) -> MUST trigger attempt 2 atomic decomposition!
    const clarify2Res = await fetch(`${baseUrl}/api/nodes/demo-topic/n1/intent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        intent: 'clarify_widget',
        widgetId: 'card-b',
      }),
    });
    assert.equal(clarify2Res.status, 200);
    const clarify2Json = (await clarify2Res.json()) as IntentResponse;
    await waitForEvent(events, (e) => e.type === 'ai_turn_end' && e.turnId === clarify2Json.turnId);
    const prompt2 = (mockAcp.promptCalls.at(-1)?.blocks[0] as { type: 'text'; text: string }).text;
    assert.ok(prompt2.includes('第 2 次拆解重讲'));
    assert.ok(prompt2.includes('2–3 张极简原子知识卡'));
    assert.ok(prompt2.includes('replacesWidgetId: "card-b"'));

    // AGY calls MCP with replacesWidgetId: 'card-b' to replace card-b with 2 atomic cards + 1 interactive demo
    await callMcp(4, 'studio_upsert_knowledge_card', {
      widgetId: 'card-atomic-1',
      title: '第一步：菜市场买苹果',
      markdown: '第一筐 5 元，第二筐 6 元。',
      variant: 'concept',
      replacesWidgetId: 'card-b',
    });
    await callMcp(5, 'studio_upsert_knowledge_card', {
      widgetId: 'card-atomic-2',
      title: '第二步：算平均单价',
      markdown: '总花销除以总斤数就是加权均价。',
      variant: 'concept',
      replacesWidgetId: 'card-b',
    });
    await callMcp(6, 'studio_render_interactive_widget', {
      widgetId: 'lab-atomic-3',
      title: '买苹果均价小演示',
      html: '<!doctype html><html><body><div>Apple Lab</div></body></html>',
      replacesWidgetId: 'card-b',
    });

    const finalWs = (await (await fetch(`${baseUrl}/api/nodes/demo-topic/n1`)).json()) as NodeWorkspaceResponse;
    const cardBAfter = finalWs.board.widgets.find((w) => w.id === 'card-b');
    const a1 = finalWs.board.widgets.find((w) => w.id === 'card-atomic-1');
    const a2 = finalWs.board.widgets.find((w) => w.id === 'card-atomic-2');
    const a3 = finalWs.board.widgets.find((w) => w.id === 'lab-atomic-3');

    assert.ok(cardBAfter && cardBAfter.type === 'knowledge-card');
    assert.equal(cardBAfter.collapsed, true);
    assert.deepEqual(cardBAfter.data.supersededByIds, ['card-atomic-1', 'card-atomic-2', 'lab-atomic-3']);

    assert.ok(a1 && a1.type === 'knowledge-card');
    assert.equal(a1.data.masteryStatus, 'unread');
    assert.equal(a1.data.replacesWidgetId, 'card-b');
    assert.equal(a1.data.clarifyCount, 2);
    assert.equal(a1.layout.x, cardBAfter.layout.x);
    assert.equal(a1.layout.y, cardBAfter.layout.y);

    assert.ok(a2 && a2.type === 'knowledge-card' && a2.data.masteryStatus === 'unread' && a2.data.clarifyCount === 2);
    assert.ok(a3 && a3.type === 'interactive-web' && a3.data.masteryStatus === 'unread' && a3.data.clarifyCount === 2);

    // All non-collapsed widgets must not overlap
    const visible = finalWs.board.widgets.filter((w) => !w.collapsed);
    for (let i = 0; i < visible.length; i += 1) {
      for (let j = i + 1; j < visible.length; j += 1) {
        const x = visible[i].layout;
        const y = visible[j].layout;
        const overlap = !(x.x + x.w <= y.x || y.x + y.w <= x.x || x.y + x.h <= y.y || y.y + y.h <= x.y);
        assert.equal(overlap, false, `Visible widgets ${visible[i].id} and ${visible[j].id} overlap!`);
      }
    }

    // Compact board summary includes ink-group + masteryStatus + collapsed metadata
    const boardSummary = await callMcp(7, 'studio_get_board_state', {});
    const summaryWidgets = (boardSummary.board as { widgets: Array<Record<string, unknown>> }).widgets;
    assert.ok(summaryWidgets.some((w) => w.id === 'ink-1' && w.type === 'ink-group' && w.strokeCount === 1));
    assert.ok(summaryWidgets.some((w) => w.id === 'card-orig' && w.collapsed === true));
  } finally {
    ws.close();
    await studio.close();
    await tmp.cleanup();
  }
});
