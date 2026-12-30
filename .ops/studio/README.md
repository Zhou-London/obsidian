# Vault Studio — 交互式学习工作台

基于 [`open-board`](https://github.com/Zhou-London/open-board) 组合构建的独立个人知识库学习服务：

- **底层复用 `open-board`**：直接通过 `github:Zhou-London/open-board` 复用无限画布、手绘笔迹（Apple Pencil + 自动看图）、原生矢量缩放、多 ACP 客户端运行时、内嵌 Streamable HTTP `/mcp` + stdio 桥接、双权限模式与 HeroUI v3 主题/字体系统。
- **Vault 学习业务层**：提供首页学习总览、React Flow + Dagre 交互式路线图、艾宾浩斯遗忘池草稿纸复习、节点理解度追踪、测试题卡（`vault_push_quiz`）与确认归档闭环（`vault_propose_archive`），所有学习与 SRS 状态依然严格通过 `vaultctl.py` 读写。

## 安装、构建与运行

```bash
cd .ops/studio
pnpm install
pnpm typecheck
pnpm build
pnpm test

# 启动独立 Vault Studio（默认监听 http://127.0.0.1:4460，自动识别上级 Vault 根目录）
pnpm start
```

## 常用配置项

| CLI 参数 | 环境变量 | 默认值 | 说明 |
| :--- | :--- | :--- | :--- |
| `--vault-root` | `VAULT_ROOT` | 自动探测上级 Vault 根目录 | Obsidian Vault 根目录 |
| `--host` | `VAULT_STUDIO_HOST` | `127.0.0.1` | 监听地址 |
| `--port` | `VAULT_STUDIO_PORT` | `4460` | 监听端口 |
| `--data-dir` | `VAULT_STUDIO_DATA_DIR` | `~/.vault-studio` | 运行时配置与会话索引目录（不污染 Vault Git 工作区） |
| `--web-dist` | `VAULT_STUDIO_WEB_DIST` | `dist/web` | 前端静态构建目录 |
