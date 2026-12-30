import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  makeVaultBoardId,
  startVaultStudioServer,
  validateVaultRoot,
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
    // Create an isolated lightweight copy of the real Vault (.obsidian, .ops/bin, .ops/config.yaml, .ops/srs, and 30-Investing)
    await fs.mkdir(path.join(tmpVault, '.obsidian'), { recursive: true });
    await fs.mkdir(path.join(tmpVault, '.ops'), { recursive: true });
    await fs.cp(path.join(realVaultRoot, '.ops', 'bin'), path.join(tmpVault, '.ops', 'bin'), {
      recursive: true,
    });
    await fs.cp(path.join(realVaultRoot, '.ops', 'config.yaml'), path.join(tmpVault, '.ops', 'config.yaml'));
    await fs.cp(path.join(realVaultRoot, '.ops', 'srs'), path.join(tmpVault, '.ops', 'srs'), {
      recursive: true,
    });
    await fs.cp(path.join(realVaultRoot, '30-Investing'), path.join(tmpVault, '30-Investing'), {
      recursive: true,
    });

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
