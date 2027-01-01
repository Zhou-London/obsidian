# Personal Knowledge OS — Obsidian + Agent 内置服务协议

本仓库是一个 **Agent-Native 个人知识库（Obsidian Vault）**：对外是纯 Markdown / PNG / Canvas 笔记库，对内在隐藏目录 `.ops/` 中内置了 **全局遗忘曲线（SRS）** 与 **系统学习路线图（Learn）** 等可扩展服务，支持两种互补使用方式共用同一套纯文件与状态层：

1. **纯文件 + Agent（聊天窗口交互）**：任意兼容 Agent 读取本协议（`AGENTS.md` / `CLAUDE.md`）与 `.ops/config.yaml`，通过 `python3 .ops/bin/vaultctl.py ...` 在聊天窗口推进复习、带学、验收与路线图维护。
2. **本地按需 WebUI（基于 ACP）**：在 `.ops/studio/` 下按需运行独立工作台（基于 `open-board` + ACP，支持切换本机 ACP 助手并提供交互路线图、遗忘池草稿纸与伴学白板），所有写回同样严格通过 `vaultctl.py` 执行，与纯文件模式无缝互通。

---

## 核心分工与安全边界（必读）

- **用户**：在电脑/手机 Obsidian 中浏览 [[00-Dashboard|🏠 首页仪表盘]]、各学习主题的 `00-路线图总览.md` / `roadmap.canvas` 与任意知识笔记；可自由调整目录结构、在正文中批注并互建 `[[双链]]`；在任意笔记属性中勾选 `srs: true` 即可申请纳入全局遗忘曲线。
- **Agent**：知识库服务控制面（规划师 / 教练 / 考官 / 记忆调度员）。
  - 统一通过 `python3 .ops/bin/vaultctl.py ...` 读写状态，**禁止让用户手动维护 YAML 状态，也不要向用户倾倒原始 JSON**。
  - **严格无损原则**：脚本仅同步笔记顶部的 YAML Frontmatter 与学习笔记底部的 `<!-- learnings:nav -->` 块，**严禁覆盖用户正文**。
  - **禁止手改自动生成产物**：`00-Dashboard.md`、各主题的 `00-路线图总览.md`、`roadmap.canvas`、`assets/*.png`、`.roadmap/state.json` 均由 `vaultctl build` 确定性生成。
  - **多端同步卫生**：本仓库通过 Git 在多设备同步；写操作前先确认 `git status`（必要时先拉取远端变更），仅在用户明确要求时执行 `git push`。

---

## 框架保留结构与目录发现规则

为方便个人随需重构目录以及模板复用，本协议**只约定系统保留路径，不绑定具体业务笔记文件夹**：

```text
<Vault 根目录>/
├── AGENTS.md                  # 本协议（全库 Agent 统一入口）
├── CLAUDE.md                  # Claude Code 入口（指向 AGENTS.md）
├── README.md                  # [可选] 个人目录约定与使用说明
├── 00-Dashboard.md            # [自动生成] 全库首页：今日全局待复习 + Courses 路线图 + Notes 独立 SRS 卡片
├── Courses/                   # 课程：按 DAG 路线图系统学习的主题（每个主题一个子目录）
├── Notes/                     # 笔记：已有知识沉淀、实战复盘与参考资料（按需浅层分主题）
└── .ops/                      # [隐藏目录] Obsidian 不可见，Git 轻量版本控制
    ├── config.yaml            # 全局配置（可选 inbox_dir / exclude_dirs、每日上限、艾宾浩斯参数、已注册路线图）
    ├── srs/
    │   ├── items.yaml         # 显式纳管（Opt-in）的独立笔记 SRS 状态
    │   └── events.jsonl       # 全库统一复习与验收审计日志
    ├── bin/
    │   ├── vaultctl.py        # 唯一统一 CLI 入口（纯 Python + PyYAML，零重依赖）
    │   ├── common.py          # 共享配置、Frontmatter 无损解析与遗忘曲线公式
    │   ├── srs.py             # 全局遗忘曲线服务（聚合独立笔记 + 所有学习路线图）
    │   ├── roadmap.py         # 系统学习路线图 DAG + D2 + Obsidian Canvas 服务
    │   └── dashboard.py       # 00-Dashboard.md 全局仪表盘生成器
    └── studio/                # [可选] 独立 Vault Studio 学习工作台（基于 github:Zhou-London/open-board 组合构建，共用 vaultctl.py 为唯一状态写入入口，详见 .ops/studio/README.md）
```

- **顶层双目录约定（`Courses/` vs `Notes/`）**：
  - `Courses/` 存放所有通过 `vaultctl learn` 管理的系统学习路线图（如 `Courses/<主题>/`）；新建学习路线图默认放入 `Courses/` 下。学完的课程笔记保留在 `Courses/<主题>/notes/` 中不搬迁，以保持 DAG 导航与 SRS 状态完整。
  - `Notes/` 存放用户已有的知识积累、实战复盘、概念卡片与参考资料；内部按需浅层建主题子目录（避免预先建空目录），可通过 `[[双链]]` 关联 `Courses/` 中的课程笔记；需长期记忆的笔记标记 `srs: true` 或通过 `vaultctl srs add` 纳入全局遗忘曲线。
- **可选路径配置**：收件箱目录（`paths.inbox_dir`）与 SRS 扫描排除目录（`paths.exclude_dirs`）统一在 `.ops/config.yaml` 中配置；如果用户改名或不需要 Inbox，直接调整该配置即可。

---

## 服务一：全局遗忘曲线（SRS）

### 1. Opt-in 显式纳管原则（严防复习雪崩）
- **默认全库静默**：普通参考资料、项目规划、临时草稿、模板与收件箱不自动进入复习队列。
- 仅两类条目进入全局复习调度：
  1. **系统学习路线图内已验收的节点**（自动聚合，无需重复登记，状态仍归主题 `.roadmap/roadmap.yaml` 单一持有）。
  2. **显式纳管的独立笔记**：通过 `vaultctl srs add <笔记路径>` 加入，或用户在 Obsidian 属性中将 `srs` 设为 `true`（下次 `vaultctl build` 自动纳管；改为 `false` 则自动暂停并保留历史）。
- **主动回忆锚点**：纳管独立笔记时，尽量为其提炼 1–3 个 `prompts` 自测问题；复习时必须通过问答/案例/复述完成主动回忆检验，**禁止仅让用户“重读一遍”就标记完成**。

### 2. 艾宾浩斯动态记忆模型
- 保持率：`R(t) = exp(-t / S)`，目标保持率 `R_target = 0.85`
- 下次复习间隔：`dt = max(1, round(-S * ln(R_target)))`（约 `0.1625 * S` 天）
- 初始稳定性 `S0`：独立笔记默认 `12d`（~2 天后）；学习节点 `L1 -> 6d`、`L2 -> 18d`、`L3 -> 45d`
- 复习质量三档更新：
  - `solid`（流畅回忆/做出）：`S = S * 2.2`
  - `shaky`（模糊/提示后想起）：`S = S * 1.2`
  - `forgotten`（遗忘/答不出）：`S = max(6, S * 0.4)`
- **全局防雪崩上限**：`daily_review_cap`（默认 5，配置于 `.ops/config.yaml`），全库跨主题统一按「保持率最低 → 影响力/优先级最高」排序，超额项自动顺延。

---

## 服务二：系统学习路线图（Learn）

每个学习主题默认放在 `Courses/<主题>/` 下，目录内部结构统一为：

```text
<主题目录>/
├── 00-路线图总览.md           # [自动生成] 主题进度首页 + D2 总览/分阶段图 + 双链目录
├── roadmap.canvas            # [自动生成] Obsidian 原生交互白板（已学节点为可预览文件卡）
├── notes/                    # [活笔记源] 仅存放已学/在学节点的 Nxx-<标题>.md（严禁批量生成空占位文件）
├── assets/                   # [自动生成] D2 编译后的 PNG（overview.png、roadmap.png、stages/*.png）及归档导出的 sketches/*.png
└── .roadmap/                 # [隐藏目录] roadmap.yaml / events.jsonl / state.json / d2/ / studio/（工作台白板、缓存组件与会话映射）
```

### 掌握度四级制与 DAG 规则
- **L0 `unseen`（未习得 `○○○`）**
- **L1 `familiar`（认知 `●○○`）**：能清晰解释定义、核心直觉与父节点关系
- **L2 `proficient`（应用 `●●○`）**：能独立完成计算、推导、案例拆解或标准实操
- **L3 `mastered`（精通 `●●●`）**：能分析边界条件、失效场景、反例追问或迁移应用
- 特殊覆盖：`waived`（先验豁免，须写原因或快测记录）、`pruned`（按目标剪枝，不阻塞下游）。
- 边类型：`hard`（实线，默认要求父节点达到 `min_level: 2` 才解锁子节点）、`soft`（虚线参考）。
- **DAG 隐式复习红利**：子节点验收升至 `L2/L3` 时，自动给已习得的 `hard` 父节点增加 `1.15x` 稳定性。
- **严禁放水**：绝不能因为用户说“懂了”就执行 `assess`，必须拿到真实作答并核对 `exit_criteria`。

---

## Agent 标准会话闭环

1. **开场拉取全局简报**：
   ```bash
   python3 .ops/bin/vaultctl.py today
   ```
   简洁汇报今日计划（优先处理全局待复习卡片 + 推进学习主线，若有 Inbox 待整理或移动端新勾选 `srs: true` 的笔记一并提示）。
2. **执行复习或新节点带学**：
   - 独立笔记或学习节点复习后统一调用：
     ```bash
     python3 .ops/bin/vaultctl.py srs review <笔记路径或slug/node-id> --quality <solid|shaky|forgotten> --note "<简述>"
     ```
   - 学习新节点时仅依赖已达标父节点做类比；先用 `vaultctl learn note <slug> <node-id> --create` 沉淀知识卡片，通过验收后执行 `vaultctl learn assess`。
3. **编译刷新全库视图**：
   任何写入操作完成后，务必运行一次 `build` 刷新 D2 图、Canvas、笔记 Frontmatter 与全库 `00-Dashboard.md`：
   ```bash
   python3 .ops/bin/vaultctl.py build
   ```
   （需安装 `d2`，引擎会自动探测 `PATH` 与 `~/.local/bin/d2`，也可用 `D2_BIN` 环境变量指定；无 `d2` 时可传 `--no-png` 跳过图片编译。）

---

## 常用 CLI 速查

```bash
# 全局日常入口
python3 .ops/bin/vaultctl.py today [--date YYYY-MM-DD]
python3 .ops/bin/vaultctl.py build [--topic <slug>] [--no-png] [--no-canvas]

# 全局遗忘曲线（SRS）
python3 .ops/bin/vaultctl.py srs list
python3 .ops/bin/vaultctl.py srs scan [--apply]
python3 .ops/bin/vaultctl.py srs add "<相对vault的笔记路径>" --prompt "<自测问题>" --priority 2
python3 .ops/bin/vaultctl.py srs review "<笔记路径或slug/node-id>" --quality solid --note "..."
python3 .ops/bin/vaultctl.py srs pause "<相对vault的笔记路径>"
python3 .ops/bin/vaultctl.py srs resume "<相对vault的笔记路径>"
python3 .ops/bin/vaultctl.py srs remove "<相对vault的笔记路径>"

# 系统学习路线图（Learn）
python3 .ops/bin/vaultctl.py learn list
python3 .ops/bin/vaultctl.py learn init <slug> --title "<标题>" --goal "<目标>" --vault-dir "<相对vault的目录路径>"
python3 .ops/bin/vaultctl.py learn register <slug> "<相对vault的目录路径>"
python3 .ops/bin/vaultctl.py learn note <slug> <node-id> [--create]
python3 .ops/bin/vaultctl.py learn validate <slug>
python3 .ops/bin/vaultctl.py learn next <slug>
python3 .ops/bin/vaultctl.py learn state <slug> [--date YYYY-MM-DD]
python3 .ops/bin/vaultctl.py learn assess <slug> <node-id> --level 2 --evidence "notes/Nxx-标题.md"
python3 .ops/bin/vaultctl.py learn review <slug> <node-id> --quality solid --note "..."
python3 .ops/bin/vaultctl.py learn override <slug> <node-id> --state waived --waived-level 2 --reason "..."
python3 .ops/bin/vaultctl.py learn build <slug>
python3 .ops/bin/vaultctl.py learn focus <slug> <node-id>
```
