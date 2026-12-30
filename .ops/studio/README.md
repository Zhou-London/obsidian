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
| `--data-dir` | `VAULT_STUDIO_DATA_DIR` | `~/.vault-studio` | 运行时配置与会话索引目录（支持 `prompts/vault/*.md` 热覆写，不污染 Vault Git 工作区） |
| `--prompts-dir` | `VAULT_STUDIO_PROMPTS_DIR` | `.ops/studio/prompts/` | 外置 Markdown 教学提示词目录（修改 `.md` 后下一轮对话热生效，无需重编译） |
| `--web-dist` | `VAULT_STUDIO_WEB_DIST` | `dist/web` | 前端静态构建目录 |

## 外置提示词模板

所有教学、拆解、测试、停笔观察与遗忘池点评提示词均独立存放在 `.ops/studio/prompts/*.md` 中，修改后下一轮对话自动热加载生效：

- `system.md` / `teaching-rules.md`：教练身份、防放水铁律、白板优先规范
- `enter-node.md` / `start-test.md` / `challenge-advanced.md` / `generate-widget.md`
- `clarify-widget-first.md` / `clarify-widget-split.md`：点击「没懂」后的第 1 次通俗重讲与第 2+ 次原子拆解
- `pen-observe.md` / `review-item.md` / `chat.md` / `review-observe.md`
