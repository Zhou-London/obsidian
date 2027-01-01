# Claude Code Entrypoint

本仓库的所有服务协议、目录发现规则、遗忘曲线（SRS）与系统学习路线图（Learn）规范均以根目录 [AGENTS.md](./AGENTS.md) 为唯一权威入口。

开始处理本知识库中的任务前，请先完整阅读并严格遵循：
1. `AGENTS.md`（核心安全边界、无损原则、会话闭环与 CLI 速查）
2. `.ops/config.yaml`（全局 SRS 参数、路径约定与已注册路线图）
3. 统一通过 `python3 .ops/bin/vaultctl.py ...` 读写状态，严禁手改自动生成产物（`00-Dashboard.md`、`00-路线图总览.md`、`roadmap.canvas`、`assets/*.png`、`.roadmap/state.json`）。
