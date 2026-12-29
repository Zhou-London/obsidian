# Vault Study — Open Board 外部插件

本目录将 Obsidian Knowledge OS 的学习路线图（React Flow DAG）、艾宾浩斯遗忘池、伴学白板、掌握度追踪与无损归档封装为独立的 **Open Board 外部插件**（[`open-board-plugin.json`](./open-board-plugin.json)）。

- 唯一状态写入仍严格通过 `.ops/bin/vaultctl.py`，白板数据直读直写各主题 `<topicDir>/.roadmap/studio/<nodeId>/`。
- 前端产物 `dist/web/web.js` 与 `dist/web/web.css` 复用 Open Board 宿主的 React / HeroUI / 路由运行时，不重复打包。

## 构建与接入

```bash
cd .ops/board-plugin
pnpm install
pnpm build
```

在 Open Board 网页端的 **设置 → 扩展插件 → 添加插件** 中填入本仓库根目录（如 `/home/Zhou/vault`），即可自动发现 `.ops/board-plugin/open-board-plugin.json` 并按需启停。
