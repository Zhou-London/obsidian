import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  VaultService,
  buildReviewObservePrompt,
  buildVaultIntentPrompt,
  buildVaultSystemContextPrompt,
  createVaultPromptLoader,
  makeVaultBoardId,
  startVaultStudioServer,
  validateVaultRoot,
  type NodePromptContext,
} from '../src/server/index.js';

async function mkTmpDir(prefix: string): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

async function fetchJson<T = Record<string, unknown>>(
  url: string,
  init?: RequestInit,
): Promise<{ status: number; body: T }> {
  const res = await fetch(url, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : {}) as T };
}

async function copyVaultFixture(realVaultRoot: string, tmpVault: string): Promise<void> {
  await fs.mkdir(path.join(tmpVault, '.obsidian'), { recursive: true });
  await fs.mkdir(path.join(tmpVault, '.ops'), { recursive: true });
  await fs.cp(path.join(realVaultRoot, '.ops', 'bin'), path.join(tmpVault, '.ops', 'bin'), {
    recursive: true,
  });
  await fs.cp(path.join(realVaultRoot, '.ops', 'config.yaml'), path.join(tmpVault, '.ops', 'config.yaml'));
  await fs.cp(path.join(realVaultRoot, '.ops', 'srs'), path.join(tmpVault, '.ops', 'srs'), {
    recursive: true,
  });
  await fs.cp(path.join(realVaultRoot, 'Courses'), path.join(tmpVault, 'Courses'), {
    recursive: true,
  });
}

test('validateVaultRoot rejects invalid directories and accepts a valid Vault root', async () => {
  const emptyDir = await mkTmpDir('vs-invalid-');
  try {
    const bad = await validateVaultRoot(emptyDir);
    assert.equal(bad.ok, false);

    const realVaultRoot = path.resolve(process.cwd(), '../..');
    const good = await validateVaultRoot(realVaultRoot);
    assert.equal(good.ok, true);
  } finally {
    await fs.rm(emptyDir, { recursive: true, force: true });
  }
});

test('Standalone Vault Studio boots on open-board, serves Vault APIs, preserves legacy N03 boards, and runs Vault MCP tools', async () => {
  const realVaultRoot = path.resolve(process.cwd(), '../..');
  const tmpVault = await mkTmpDir('vs-vault-copy-');
  const dataDir = await mkTmpDir('vs-data-');

  try {
    await copyVaultFixture(realVaultRoot, tmpVault);

    const handle = await startVaultStudioServer({
      vaultRoot: tmpVault,
      dataDir,
      host: '127.0.0.1',
      port: 0,
    });
    const base = `http://127.0.0.1:${handle.port}`;

    try {
      // 1. Health identifies vault-studio + vault-study extension
      const health = await fetchJson<{ ok: boolean; name: string; extensions: string[] }>(
        `${base}/api/health`,
      );
      assert.equal(health.status, 200);
      assert.equal(health.body.ok, true);
      assert.equal(health.body.name, 'vault-studio');
      assert.ok(health.body.extensions.includes('vault-study'));

      // 2. Home summary & Roadmap DAG & Review Pool
      const home = await fetchJson<{
        roadmaps: Array<{ slug: string; title: string; totalActive: number }>;
      }>(`${base}/api/vault/home`);
      assert.equal(home.status, 200);
      assert.ok(home.body.roadmaps.length >= 1);
      const slug = home.body.roadmaps[0].slug;

      const roadmap = await fetchJson<{
        slug: string;
        nodes: Array<{ id: string; code: string }>;
        edges: unknown[];
      }>(`${base}/api/vault/roadmaps/${encodeURIComponent(slug)}`);
      assert.equal(roadmap.status, 200);
      assert.ok(roadmap.body.nodes.length >= 20);
      assert.ok(roadmap.body.edges.length >= 15);

      const review = await fetchJson<{ items: unknown[] }>(`${base}/api/vault/review-pool`);
      assert.equal(review.status, 200);
      assert.ok(Array.isArray(review.body.items));

      // 3. Load N03 workspace and verify interactive-web HTML URL normalization + CSP serving
      const n03Node = roadmap.body.nodes.find((n) => n.code === 'N03') ?? roadmap.body.nodes[0];
      const workspace = await fetchJson<{
        boardId: string;
        board: {
          widgets: Array<{ id: string; type: string; data: { htmlUrl?: string } }>;
        };
      }>(`${base}/api/vault/nodes/${encodeURIComponent(slug)}/${encodeURIComponent(n03Node.id)}`);
      assert.equal(workspace.status, 200);
      assert.equal(workspace.body.boardId, makeVaultBoardId(slug, n03Node.id));

      const webWidget = workspace.body.board.widgets.find((w) => w.type === 'interactive-web');
      if (webWidget?.data?.htmlUrl) {
        assert.ok(
          webWidget.data.htmlUrl.startsWith('/api/boards/'),
          `Expected normalized htmlUrl, got: ${webWidget.data.htmlUrl}`,
        );
        const htmlRes = await fetch(`${base}${webWidget.data.htmlUrl}`);
        assert.equal(htmlRes.status, 200);
        assert.match(htmlRes.headers.get('content-security-policy') ?? '', /default-src 'none'/);
        assert.match(await htmlRes.text(), /data-open-board-bridge="theme"/);
      }

      // 4. Verify Vault MCP tools are exposed alongside Open Board core MCP tools
      const mcpList = await fetchJson<{ result: { tools: Array<{ name: string }> } }>(`${base}/mcp`, {
        method: 'POST',
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
      });
      const toolNames = mcpList.body.result.tools.map((t) => t.name);
      assert.ok(toolNames.includes('board_upsert_card'));
      assert.ok(toolNames.includes('board_render_web_widget'));
      assert.ok(toolNames.includes('vault_push_quiz'));
      assert.ok(toolNames.includes('vault_propose_archive'));

      // 5. Call vault_push_quiz on isolated copy
      const boardId = makeVaultBoardId(slug, n03Node.id);
      const quizRes = await fetchJson<{ result: { isError?: boolean } }>(`${base}/mcp`, {
        method: 'POST',
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: {
            name: 'vault_push_quiz',
            arguments: {
              boardId,
              title: 'N03 核心检验',
              targetLevel: 2,
              questions: [
                {
                  type: 'choice',
                  prompt: '买卖价差（Spread）扩大通常意味着什么？',
                  options: ['流动性下降', '流动性上升'],
                },
              ],
            },
          },
        }),
      });
      assert.equal(quizRes.body.result.isError ?? false, false);

      // 6. Call vault_propose_archive on isolated copy
      const archiveRes = await fetchJson<{ result: { isError?: boolean } }>(`${base}/mcp`, {
        method: 'POST',
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: {
            name: 'vault_propose_archive',
            arguments: {
              boardId,
              recommendedLevel: 2,
              summary: '掌握订单簿、买卖价差与流动性冲击。',
              noteMarkdown: '## 核心结论\n\n价差反映即时成交成本。',
            },
          },
        }),
      });
      assert.equal(archiveRes.body.result.isError ?? false, false);

      const refreshed = await fetchJson<{
        board: { pendingArchive?: { recommendedLevel: number }; widgets: Array<{ type: string }> };
      }>(`${base}/api/vault/nodes/${encodeURIComponent(slug)}/${encodeURIComponent(n03Node.id)}`);
      assert.ok(refreshed.body.board.widgets.some((w) => w.type === 'quiz'));
      assert.equal(refreshed.body.board.pendingArchive?.recommendedLevel, 2);
    } finally {
      await handle.close();
    }
  } finally {
    await fs.rm(tmpVault, { recursive: true, force: true });
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('Vault Studio external Markdown prompt templates render all intents and hot-reload custom overrides', async () => {
  const overrideDir = await mkTmpDir('vs-prompts-override-');
  try {
    const loader = createVaultPromptLoader({ promptsDir: overrideDir });
    const ctx: NodePromptContext = {
      slug: 'trading-101',
      topicTitle: '从零入门交易',
      node: {
        id: 'n03-order-types',
        code: 'N03',
        title: '订单类型与执行滑点',
        stage: 'S1',
        summary: '市价单、限价单、止损单与滑点机制',
        level: 1,
        effectiveLevel: 1,
        derivedState: 'familiar',
        statusOverride: null,
        overrideReason: null,
        waivedLevel: null,
        reviewDue: false,
        retention: null,
        stabilityDays: null,
        lastReviewedAt: null,
        nextReviewAt: null,
        reviewCount: 0,
        estHours: 2,
        remainingHoursToTarget: 1,
        downstreamCount: 2,
        onCriticalPath: true,
        unmetPrereqs: [],
        softParents: [],
        exitCriteria: {
          '1': '说清市价单与限价单区别',
          '2': '计算吃穿多档盘口的成交滑点',
          '3': '分析跳空行情中止损单失效的边界条件',
        },
        noteRelPath: null,
        hasStudioBoard: false,
        hasSession: false,
      },
      parents: [],
      children: [],
      board: {
        version: 1,
        boardId: 'vault:trading-101/n03-order-types',
        revision: 1,
        updatedAt: new Date().toISOString(),
        viewport: { x: 0, y: 0, zoom: 1 },
        widgets: [
          {
            id: 'w-card-1',
            type: 'card',
            title: '核心订单类型',
            layout: { x: 448, y: 24, w: 480, h: 320, z: 2 },
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            createdBy: 'ai',
            data: { variant: 'concept', markdown: '市价单立刻成交' },
          },
        ],
      },
      noteMarkdown: null,
    };

    // 1. Default templates render cleanly across all intents
    const sys = buildVaultSystemContextPrompt(ctx, loader);
    assert.match(sys, /N03/);
    assert.match(sys, /vault_push_quiz/);

    const enter = buildVaultIntentPrompt(ctx, { intent: 'enter_node' }, loader);
    assert.match(enter, /首次进入节点开讲/);
    assert.match(enter, /白板优先/);

    const testPrompt = buildVaultIntentPrompt(ctx, { intent: 'start_test', targetLevel: 2 }, loader);
    assert.match(testPrompt, /基础知识/);
    assert.match(testPrompt, /计算吃穿多档盘口的成交滑点/);

    const clarify1 = buildVaultIntentPrompt(
      ctx,
      { intent: 'clarify_widget', widgetId: 'w-card-1', clarifyAttempt: 1 },
      loader,
    );
    assert.match(clarify1, /第 1 次通俗重讲/);
    assert.match(clarify1, /replacesWidgetId: "w-card-1"/);

    const clarify2 = buildVaultIntentPrompt(
      ctx,
      { intent: 'clarify_widget', widgetId: 'w-card-1', clarifyAttempt: 2 },
      loader,
    );
    assert.match(clarify2, /原子化拆解/);

    const pen = buildVaultIntentPrompt(
      ctx,
      { intent: 'pen_idle_observe', sketchWidgetId: 'ink-9' },
      loader,
    );
    assert.match(pen, /\[SILENT_OK\]/);
    assert.match(pen, /ink-9/);

    const reviewObs = buildReviewObservePrompt(
      { target: 'trading-101/n03-order-types', title: '订单类型与执行滑点', prompts: ['市价单何时产生滑点？'] },
      '参考要点',
      loader,
    );
    assert.match(reviewObs, /遗忘池主动回忆复习/);
    assert.match(reviewObs, /市价单何时产生滑点/);

    // 2. Live override file hot-reloads immediately without restart
    const customEnter = path.join(overrideDir, 'enter-node.md');
    await fs.writeFile(customEnter, 'CUSTOM_COACH_V1\n{{nodeHeader}}\n');
    assert.match(buildVaultIntentPrompt(ctx, { intent: 'enter_node' }, loader), /^CUSTOM_COACH_V1/);

    await fs.writeFile(customEnter, 'CUSTOM_COACH_V2_EDITED\n{{nodeHeader}}\n');
    assert.match(buildVaultIntentPrompt(ctx, { intent: 'enter_node' }, loader), /^CUSTOM_COACH_V2_EDITED/);

    await fs.rm(customEnter);
    assert.match(buildVaultIntentPrompt(ctx, { intent: 'enter_node' }, loader), /首次进入节点开讲/);

    // 3. Existing Obsidian note body is surfaced to the AI to prevent overwriting annotations
    const ctxWithNote: NodePromptContext = {
      ...ctx,
      noteMarkdown: '# N03 笔记\n\n我的个人批注：周末跳空时市价止损会滑点。',
    };
    const chatWithNote = buildVaultIntentPrompt(
      ctxWithNote,
      { intent: 'chat', text: '我做完进阶题了' },
      loader,
    );
    assert.match(chatWithNote, /当前已有 Obsidian 笔记正文/);
    assert.match(chatWithNote, /我的个人批注：周末跳空时市价止损会滑点/);
  } finally {
    await fs.rm(overrideDir, { recursive: true, force: true });
  }
});

test('getRoadmapGraph recomputes live reviewDue across stale state.json and missing state.json via vaultctl learn state', async () => {
  const realVaultRoot = path.resolve(process.cwd(), '../..');
  const tmpVault = await mkTmpDir('vs-stale-state-');
  const dataDir = await mkTmpDir('vs-stale-data-');

  try {
    await copyVaultFixture(realVaultRoot, tmpVault);

    const statePath = path.join(tmpVault, 'Courses', '从零入门交易', '.roadmap', 'state.json');
    const stateObj = JSON.parse(await fs.readFile(statePath, 'utf-8')) as {
      metrics: { as_of: string; review_due_total: number };
      stages: Array<{ review_due: number }>;
      nodes: Record<string, { review_due: boolean; retention: number | null }>;
    };
    stateObj.metrics.as_of = '2026-12-28';
    stateObj.metrics.review_due_total = 0;
    for (const st of stateObj.stages) st.review_due = 0;
    for (const node of Object.values(stateObj.nodes)) {
      node.review_due = false;
      node.retention = 0.946;
    }
    await fs.writeFile(statePath, JSON.stringify(stateObj, null, 2));

    const handle = await startVaultStudioServer({
      vaultRoot: tmpVault,
      dataDir,
      host: '127.0.0.1',
      port: 0,
    });
    const base = `http://127.0.0.1:${handle.port}`;

    try {
      // 1. Stale state.json still computes live 2027-01-01 reviewDue & retention
      const staleRes = await fetchJson<{
        asOf: string;
        metrics: { reviewDueTotal: number };
        stages: Array<{ id: string; reviewDue: number }>;
        nodes: Array<{ id: string; reviewDue: boolean; retention: number | null }>;
      }>(`${base}/api/vault/roadmaps/trading-fundamentals?date=2027-01-01`);
      assert.equal(staleRes.status, 200);
      assert.equal(staleRes.body.asOf, '2027-01-01');
      assert.equal(staleRes.body.metrics.reviewDueTotal, 3);
      const n01 = staleRes.body.nodes.find((n) => n.id === 'what-is-trading');
      assert.equal(n01?.reviewDue, true);
      assert.equal(n01?.retention, 0.7575);

      // 2. Missing state.json falls back seamlessly to read-only `vaultctl learn state`
      await fs.rm(statePath);
      const fallbackRes = await fetchJson<{
        asOf: string;
        metrics: { reviewDueTotal: number; targetMetNodes: number };
        nodes: Array<{ id: string; reviewDue: boolean }>;
      }>(`${base}/api/vault/roadmaps/trading-fundamentals?date=2027-01-01`);
      assert.equal(fallbackRes.status, 200);
      assert.equal(fallbackRes.body.asOf, '2027-01-01');
      assert.equal(fallbackRes.body.metrics.reviewDueTotal, 3);
      assert.equal(fallbackRes.body.metrics.targetMetNodes, 3);
      assert.equal(
        fallbackRes.body.nodes.find((n) => n.id === 'order-book-mechanics')?.reviewDue,
        true,
      );
    } finally {
      await handle.close();
    }
  } finally {
    await fs.rm(tmpVault, { recursive: true, force: true });
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('writeNodeNoteNonDestructive preserves existing Obsidian annotations in append mode and tracks agentId in sessions.json', async () => {
  const realVaultRoot = path.resolve(process.cwd(), '../..');
  const tmpVault = await mkTmpDir('vs-archive-append-');

  try {
    await copyVaultFixture(realVaultRoot, tmpVault);

    const vault = new VaultService(tmpVault);
    const topicDir = await vault.getTopicDir('trading-fundamentals');
    const notePath = path.join(topicDir, 'notes', 'N01-交易本质与博弈结构.md');

    // Add a personal Obsidian annotation into the existing N01 note
    const original = await fs.readFile(notePath, 'utf-8');
    const marker = '用户手写批注：不要把高风险错当成风险溢价！';
    const annotated = original.replace('<!-- learnings:nav:start -->', `${marker}\n\n<!-- learnings:nav:start -->`);
    await fs.writeFile(notePath, annotated, 'utf-8');

    // Append mode preserves frontmatter, existing body + user annotation, and nav block
    await vault.writeNodeNoteNonDestructive(
      'trading-fundamentals',
      'what-is-trading',
      '## L3 进阶补充\n\n有效市场假说失效边界分析。',
      [],
      'append',
    );
    const afterAppend = await fs.readFile(notePath, 'utf-8');
    assert.ok(afterAppend.startsWith('---\n'), 'Frontmatter preserved');
    assert.ok(afterAppend.includes(marker), 'Existing user annotation preserved');
    assert.ok(afterAppend.includes('## L3 进阶补充'), 'New section appended');
    assert.ok(afterAppend.includes('<!-- learnings:nav:start -->'), 'Bottom nav preserved');
    assert.ok(
      afterAppend.indexOf(marker) < afterAppend.indexOf('## L3 进阶补充'),
      'New content appended after existing body',
    );
    assert.ok(
      afterAppend.indexOf('## L3 进阶补充') < afterAppend.indexOf('<!-- learnings:nav:start -->'),
      'Appended content placed before bottom nav block',
    );

    // Session entry tracks agentId alongside sessionId
    await vault.setNodeSessionId(topicDir, 'what-is-trading', 'sess-hermes-1', 'hermes');
    const entry = await vault.getNodeSessionEntry(topicDir, 'what-is-trading');
    assert.deepEqual(entry, { sessionId: 'sess-hermes-1', agentId: 'hermes' });
  } finally {
    await fs.rm(tmpVault, { recursive: true, force: true });
  }
});

test('Notes API aggregates folders, serves local Notes/ assets safely, and toggles SRS lifecycle via vaultctl', async () => {
  const realVaultRoot = path.resolve(process.cwd(), '../..');
  const tmpVault = await mkTmpDir('vs-notes-api-');
  const dataDir = await mkTmpDir('vs-notes-data-');

  try {
    await copyVaultFixture(realVaultRoot, tmpVault);
    const investingNote = path.join(tmpVault, 'Notes', 'Investing', 'kelly-criterion.md');
    const algoNote = path.join(tmpVault, 'Notes', '算法刷题', 'LC-146-LRU缓存.md');
    const rootNote = path.join(tmpVault, 'Notes', 'quick-memo.md');
    const algoImg = path.join(tmpVault, 'Notes', '算法刷题', 'assets', 'lru-diagram.png');
    await fs.mkdir(path.dirname(investingNote), { recursive: true });
    await fs.mkdir(path.dirname(algoImg), { recursive: true });
    await fs.writeFile(
      investingNote,
      '---\ntags:\n- risk\n- sizing\n---\n\n# 凯利公式与仓位上限\n\n半凯利在估计误差下更稳健。\n',
      'utf-8',
    );
    await fs.writeFile(
      algoNote,
      '---\ntags:\n- leetcode\n- hash-table\n---\n\n# LC-146 LRU 缓存\n\n![LRU 结构](./assets/lru-diagram.png)\n',
      'utf-8',
    );
    await fs.writeFile(rootNote, '# 临时灵感\n\n根目录未分类笔记。\n', 'utf-8');
    // Minimal valid 1x1 transparent PNG
    const tinyPng = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
      'base64',
    );
    await fs.writeFile(algoImg, tinyPng);

    const handle = await startVaultStudioServer({
      vaultRoot: tmpVault,
      dataDir,
      host: '127.0.0.1',
      port: 0,
    });
    const base = `http://127.0.0.1:${handle.port}`;

    try {
      const home = await fetchJson<{
        notesSummary: {
          totalNotes: number;
          srsActiveCount: number;
          folders: Array<{ folder: string; label: string; noteCount: number; latestNoteTitle: string }>;
        };
      }>(`${base}/api/vault/home`);
      assert.equal(home.status, 200);
      assert.equal(home.body.notesSummary.totalNotes, 3);
      assert.equal(home.body.notesSummary.srsActiveCount, 0);
      assert.deepEqual(
        home.body.notesSummary.folders.map((f) => f.label),
        ['算法刷题', 'Investing', '未分类'],
      );
      assert.equal(home.body.notesSummary.folders[0]?.noteCount, 1);

      const list = await fetchJson<{
        totalNotes: number;
        folders: Array<{ folder: string; label: string; noteCount: number }>;
        notes: Array<{ path: string; title: string; folder: string; tags: string[]; srsStatus: string }>;
      }>(`${base}/api/vault/notes`);
      assert.equal(list.status, 200);
      assert.equal(list.body.totalNotes, 3);
      assert.deepEqual(
        list.body.folders.map((f) => f.folder),
        ['算法刷题', 'Investing', ''],
      );
      const kelly = list.body.notes.find((n) => n.path === 'Notes/Investing/kelly-criterion.md');
      assert.equal(kelly?.title, '凯利公式与仓位上限');
      assert.equal(kelly?.srsStatus, 'none');

      const content = await fetchJson<{ markdown: string }>(
        `${base}/api/vault/notes/content?path=${encodeURIComponent('Notes/Investing/kelly-criterion.md')}`,
      );
      assert.equal(content.status, 200);
      assert.match(content.body.markdown, /半凯利在估计误差下更稳健/);

      const traversal = await fetchJson(`${base}/api/vault/notes/content?path=${encodeURIComponent('../AGENTS.md')}`);
      assert.equal(traversal.status, 400);

      // Local Notes/ asset serving: note-folder + stripped `assets/` lookup & shortest-path fallback
      const folderAssetRes = await fetch(
        `${base}/api/vault/notes/assets/${encodeURIComponent('算法刷题')}/lru-diagram.png`,
      );
      assert.equal(folderAssetRes.status, 200);
      assert.equal(folderAssetRes.headers.get('content-type'), 'image/png');
      assert.equal(folderAssetRes.headers.get('x-content-type-options'), 'nosniff');
      assert.deepEqual(Buffer.from(await folderAssetRes.arrayBuffer()), tinyPng);

      const shortestAssetRes = await fetch(`${base}/api/vault/notes/assets/lru-diagram.png`);
      assert.equal(shortestAssetRes.status, 200);
      assert.deepEqual(Buffer.from(await shortestAssetRes.arrayBuffer()), tinyPng);

      const assetEscapeRes = await fetch(`${base}/api/vault/notes/assets/%2e%2e%2fAGENTS.md`);
      assert.equal(assetEscapeRes.status, 400);

      const dotAssetRes = await fetch(`${base}/api/vault/notes/assets/.gitkeep`);
      assert.equal(dotAssetRes.status, 400);

      const added = await fetchJson<{ ok: boolean; note: { srsStatus: string; prompts: string[] } }>(
        `${base}/api/vault/notes/srs`,
        {
          method: 'POST',
          body: JSON.stringify({
            path: 'Notes/Investing/kelly-criterion.md',
            action: 'add',
            prompts: ['为什么实盘通常用半凯利而非满凯利？'],
          }),
        },
      );
      assert.equal(added.status, 200);
      assert.equal(added.body.note.srsStatus, 'active');
      assert.deepEqual(added.body.note.prompts, ['为什么实盘通常用半凯利而非满凯利？']);

      const paused = await fetchJson<{ note: { srsStatus: string } }>(`${base}/api/vault/notes/srs`, {
        method: 'POST',
        body: JSON.stringify({ path: 'Notes/Investing/kelly-criterion.md', action: 'pause' }),
      });
      assert.equal(paused.status, 200);
      assert.equal(paused.body.note.srsStatus, 'paused');

      const resumed = await fetchJson<{ note: { srsStatus: string } }>(`${base}/api/vault/notes/srs`, {
        method: 'POST',
        body: JSON.stringify({ path: 'Notes/Investing/kelly-criterion.md', action: 'resume' }),
      });
      assert.equal(resumed.status, 200);
      assert.equal(resumed.body.note.srsStatus, 'active');

      const removed = await fetchJson<{ note: { srsStatus: string } }>(`${base}/api/vault/notes/srs`, {
        method: 'POST',
        body: JSON.stringify({ path: 'Notes/Investing/kelly-criterion.md', action: 'remove' }),
      });
      assert.equal(removed.status, 200);
      assert.equal(removed.body.note.srsStatus, 'none');
    } finally {
      await handle.close();
    }
  } finally {
    await fs.rm(tmpVault, { recursive: true, force: true });
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('SRS srs_id preserves Ebbinghaus stability and review history across Obsidian note moves and renames', async () => {
  const realVaultRoot = path.resolve(process.cwd(), '../..');
  const tmpVault = await mkTmpDir('vs-srs-move-');

  try {
    await copyVaultFixture(realVaultRoot, tmpVault);
    const oldRel = 'Notes/算法刷题/LC-146.md';
    const newRel = 'Notes/算法刷题/缓存与设计/LC-146-LRU缓存.md';
    const oldAbs = path.join(tmpVault, oldRel);
    const newAbs = path.join(tmpVault, newRel);
    await fs.mkdir(path.dirname(oldAbs), { recursive: true });
    await fs.writeFile(
      oldAbs,
      '---\ntags:\n- leetcode\n---\n\n# LC-146 LRU 缓存\n\n哈希表 + 双向链表实现 O(1) get/put。\n',
      'utf-8',
    );

    const vault = new VaultService(tmpVault);
    await vault.runVaultctl([
      'srs',
      'add',
      oldRel,
      '--prompt',
      '为什么需要双向链表而不是单向链表？',
      '--priority',
      '3',
      '--date',
      '2027-01-01',
    ]);
    await vault.runVaultctl([
      'srs',
      'review',
      oldRel,
      '--quality',
      'solid',
      '--note',
      '流畅写出双向链表删除节点逻辑',
      '--date',
      '2027-01-03',
    ]);

    const enrolledContent = await fs.readFile(oldAbs, 'utf-8');
    const idMatch = enrolledContent.match(/^srs_id:\s*(srs_[a-f0-9]+)$/m);
    assert.ok(idMatch, `Expected srs_id in frontmatter, got:\n${enrolledContent}`);
    const srsId = idMatch[1];

    // Simulate dragging & renaming the note inside Obsidian
    await fs.mkdir(path.dirname(newAbs), { recursive: true });
    await fs.rename(oldAbs, newAbs);

    // Even before `vaultctl build`, WebUI listNotes preserves live SRS state via srs_id
    const preBuildList = await vault.listNotes('2027-01-03');
    const movedPreview = preBuildList.notes.find((n) => n.path === newRel);
    assert.equal(movedPreview?.srsStatus, 'active');
    assert.equal(movedPreview?.stabilityDays, 26.4);
    assert.equal(movedPreview?.reviewCount, 1);
    assert.deepEqual(movedPreview?.prompts, ['为什么需要双向链表而不是单向链表？']);

    // `vaultctl build` reconciles items.yaml cleanly without losing history
    const buildOut = await vault.runVaultctl(['build', '--no-png', '--no-canvas', '--date', '2027-01-03']);
    assert.match(buildOut.stdout, /Migrated moved SRS note\(s\) via srs_id/);

    const itemsYaml = await fs.readFile(path.join(tmpVault, '.ops', 'srs', 'items.yaml'), 'utf-8');
    assert.ok(!itemsYaml.includes(oldRel), 'Old path key removed from items.yaml');
    assert.ok(itemsYaml.includes(newRel), 'New path key present in items.yaml');
    assert.ok(itemsYaml.includes(`srs_id: ${srsId}`), 'Original srs_id preserved');
    assert.ok(itemsYaml.includes('stability_days: 26.4'), 'Stability preserved across rename');
    assert.ok(itemsYaml.includes('review_count: 1'), 'Review count preserved across rename');

    const eventsLog = await fs.readFile(path.join(tmpVault, '.ops', 'srs', 'events.jsonl'), 'utf-8');
    assert.match(eventsLog, /"type": "move"/);
    assert.ok(eventsLog.includes(srsId));

    const finalContent = await fs.readFile(newAbs, 'utf-8');
    assert.ok(finalContent.includes('哈希表 + 双向链表实现 O(1) get/put。'), 'Note body untouched');
  } finally {
    await fs.rm(tmpVault, { recursive: true, force: true });
  }
});
