# Obsidian 个人知识库

由你与 Agent 共同维护的 Agent-Native 个人知识库（Obsidian Vault + 内置 `.ops/` 服务层），支持两种使用方式共用同一套纯文件与状态：

1. **纯文件 + Agent（聊天窗口交互）**：在任意支持 `AGENTS.md` / `CLAUDE.md` 的 Agent 聊天窗口中打开本仓库，Agent 读取 [.ops/config.yaml](.ops/config.yaml) 并通过 `python3 .ops/bin/vaultctl.py ...` 驱动遗忘曲线复习与路线图学习。
2. **本地按需 WebUI（基于 ACP）**：在 `.ops/studio/` 中按需启动独立交互工作台（底层组合 `github:Zhou-London/open-board`，支持切换本机 ACP 助手、路线图 DAG、遗忘池草稿纸与伴学白板，详见 `.ops/studio/README.md`），写回状态同样走 `vaultctl.py`。

- **日常入口**：[[00-Dashboard|🏠 个人知识库仪表盘]]（今日全局复习与学习路线图总览）
- **服务协议**：[[AGENTS|⚙️ Agent 服务协议与命令速查]]（全局遗忘曲线 SRS + DAG 系统学习路线图）

## 目录结构

顶层只保留两类业务目录，按需演进，避免预先建空分类：
- `Courses/`：系统学习路线图（带 DAG 依赖、掌握度与复习曲线，如 `Courses/从零入门交易/`）
- `Notes/`：已有知识沉淀、实战复盘与参考笔记（内部按需浅层建主题目录；用 `[[双链]]` 关联 `Courses/` 笔记，需复习的笔记添加 `srs: true` 即可进入全局遗忘池）

## 同步方式

已绑定私有 Git 仓库 `origin`；电脑/手机端 Obsidian 使用 **Git** 插件双向同步。
