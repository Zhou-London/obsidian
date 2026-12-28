# Vault Study Studio (V1.1)

基于 **HeroUI v3 + React 19 + Tailwind CSS v4** 与 **`agy acp` + 内嵌 Streamable HTTP MCP** 构建的交互式学习工作台（「万物皆组件」无限白板 + 移动端组件切换器），底层状态统一经 `.ops/bin/vaultctl.py` 与 Obsidian Vault 无损同步。

## 核心能力

- **首页（`/`）**：全局「遗忘池」待复习概览（无到期项时显示下次复习日期与数量）与进行中的学习主题进度卡片。
- **学习路线图（`/roadmap/:slug`）**：`≥768px` 默认展示可缩放拖拽的 `@xyflow/react` + `@dagrejs/dagre` 技能树 DAG（配阶段筛选下拉菜单），`<768px` 默认分阶段纵向列表并支持一键互切；全站采用自然中文表达（`测试`、`了解 / 基础知识 / 进阶`、`稳固 / 模糊 / 忘了`）。
- **「万物皆组件」学习工作区（`/learn/:slug/:nodeId`）**：
  - **背景自由手绘与自动聚类**：无需固定草稿箱，直接在无限白板任意空白处使用 Apple Pencil 或画笔书写（`perfect-freehand` 压感笔迹），相邻笔迹自动聚类为静默无框的 `ink-group` 组件（选中后显示拖拽/缩放/全屏及 `⋯` 菜单：`拆分墨迹 / 导出图片 / 删除`），配套可拖动折叠的悬浮画笔工具栏 `PaletteWidget`（含套索拆分/合并、4 色语义墨水、撤销/重做）。
  - **教学卡片单图标理解菜单与渐进拆解**：每张教学知识卡与交互实验组件右上角提供单图标状态菜单（`○ / ✓ / ?` → `懂了` / `没懂`）：
    - 点「没懂」零弹窗直接触发 `clarify_widget`：第 1 次换更通俗的日常类比重讲并替换原卡；再次点「没懂」自动将卡点拆解为 2–3 张极简原子卡片（及可选交互小演示），旧卡自动收起至 `查看已替换旧卡`。
    - 当前活跃教学组件全部标记「懂了」后，弹出 3 秒自动开始测试倒计时条（可点「立即开始」或「先等等」）。
  - **可交互 Web 实验组件**：AI 生成的 100% 自包含单文件 HTML 缓存在节点目录中，通过严格 CSP（`default-src 'none'; script-src 'unsafe-inline'; connect-src 'none'`）沙箱 `<iframe>` 渲染，支持 `studio:telemetry` 状态回传与全屏 `studio:escape` 快捷键退出。
  - **全局设置与停笔自动看图**：顶栏齿轮按钮打开设置弹窗（`GET/PUT /api/settings` 持久化至 `.ops/studio/.runtime/settings.json`），统一管理 `停笔自动看图`、`停笔等待时长`（`3 秒 / 5 秒`）、`仅手写笔绘画`（防误触）与 `外观主题`（跟随系统 / 浅色 / 深色）。停笔后台观察走低延迟档位，若有新用户交互会自动礼让打断、绝不阻塞对话。
  - **全站统一 Markdown + LaTeX**：AI 对话、知识卡、测试题、节点笔记、归档预览与遗忘池点评统一经 `<RichMarkdown />` 渲染（含 KaTeX 行内 `$...$` 与块级 `$$...$$` 公式）。
  - **学测归档与分级权限**：测试通过后弹出归档确认浮层，用户确认后导出选中的手绘 PNG 至 `assets/sketches/`、无损写入笔记（严格保留 YAML Frontmatter 与 `<!-- learnings:nav -->`）并调用 `vaultctl learn assess && build` 点亮路线图节点；危险命令或 Vault 外操作自动弹确认弹窗由用户决定。
- **移动端适配（`<768px`）**：不渲染无限白板，自动切换为简洁组件切换视图（默认 `AI 学习助手` 全屏，支持一键切至知识卡、交互实验、测试题、手绘组件与笔记）。
- **统一遗忘池复习流（`/review`）**：一题一屏主动回忆 + 折叠提示 + 演草区 + AI 看图/文字点评 + 底部「忘了 / 模糊 / 稳固」评分并同步 `vaultctl srs review`。

## 快速启动与常用命令

环境要求：Node 26（NVM）+ `pnpm` + Python 3（已安装 PyYAML）+ `~/.local/bin/agy`（headless Linux VPS 启动 `agy acp` 须携带 `SSH_CONNECTION=1`，`start.sh` 与后端已默认注入）。

```bash
# 1. 激活 Node 26 与 pnpm
export NVM_DIR="$HOME/.nvm" && . "$NVM_DIR/nvm.sh"

# 2. 首次安装依赖
(cd .ops/studio/server && pnpm install)
(cd .ops/studio/web && pnpm install)

# 3. 构建并启动（默认监听 http://127.0.0.1:4450）
.ops/studio/start.sh --build

# 日常启动（已构建过 dist/ 时无需 --build）
.ops/studio/start.sh

# 可选环境变量：自定义端口、隔离测试 Vault 或前端产物目录
STUDIO_PORT=4455 VAULT_ROOT=/tmp/my-test-vault .ops/studio/start.sh
```

开发检查与测试：

```bash
# 后端类型检查、编译与自动化测试（隔离临时目录，不改动真实笔记进度）
cd .ops/studio/server && pnpm run typecheck && pnpm run build && pnpm test

# 前端类型检查与生产构建
cd .ops/studio/web && pnpm run typecheck && pnpm run build
```

## 目录与数据存储约定

```text
.ops/studio/
├── README.md                  # 本说明文档
├── start.sh                   # 一键启动脚本（托管 web/dist + REST/WS/MCP）
├── shared/types.ts            # 前后端共享 TypeScript 协议类型
├── server/                    # Node 26 + TS 后端（REST + WS + /mcp + agy acp 管理）
├── web/                       # React 19 + HeroUI v3 + Tailwind v4 前端
└── .runtime/settings.json     # [已 gitignore] 本地工作台设置（自动看图、延迟、笔模式、主题）
```

节点级学习工作台数据落盘于各主题隐藏目录（Obsidian 不可见，随主题归档）：

- `<主题目录>/.roadmap/studio/sessions.json`：节点与 `agy acp` 会话 ID 映射（支持跨重启恢复上下文）
- `<主题目录>/.roadmap/studio/<node-id>/board.json`：该节点所有组件布局、手绘 `ink-group` 笔迹与对话快照
- `<主题目录>/.roadmap/studio/<node-id>/widgets/<widget-id>.html`：AI 生成的可交互 Web 组件缓存
- `<主题目录>/assets/sketches/<node-id>-*.png`：归档确认后导出并嵌入 Obsidian 笔记的手绘草图
