"""Global Obsidian Vault Dashboard (00-Dashboard.md) generator."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from common import (
    CANVAS_TOPIC_FILENAME,
    DASHBOARD_GLOBAL_FILENAME,
    DASHBOARD_TOPIC_FILENAME,
    VAULT_ROOT,
    format_frontmatter,
    get_paths_cfg,
    load_config,
    progress_bar,
    vault_rel_posix,
    wikilink_for,
)


def list_inbox_notes() -> list[Path]:
    inbox_rel = get_paths_cfg()["inbox_dir"]
    if not inbox_rel:
        return []
    inbox_dir = VAULT_ROOT / inbox_rel
    if not inbox_dir.is_dir():
        return []
    files: list[Path] = []
    for p in sorted(inbox_dir.rglob("*.md")):
        if any(part.startswith(".") for part in p.relative_to(inbox_dir).parts):
            continue
        if p.name.lower() == "readme.md":
            continue
        files.append(p)
    return files


def _prio_badge(priority: int) -> str:
    return {3: "🔴 高", 2: "🟡 中", 1: "⚪ 低"}.get(priority, "🟡 中")


def _srs_status_badge(entry: dict[str, Any]) -> str:
    if not entry["exists"]:
        return "⚠️ 文件缺失"
    if entry["paused"]:
        return "⏸️ 已暂停"
    if entry["review_due"]:
        return "⏰ 待复习"
    return "✅ 良好"


def render_global_dashboard(
    srs_state: dict[str, Any],
    roadmap_bundles: list[dict[str, Any]],
    inbox_files: list[Path],
) -> str:
    cfg = load_config()
    vault_name = cfg.get("vault_name", "个人知识库")
    inbox_rel = get_paths_cfg()["inbox_dir"]
    as_of = srs_state["as_of"]

    fm = {
        "title": f"{vault_name} · 总览首页",
        "as_of": as_of,
        "global_review_due": srs_state["review_due_total"],
        "srs_total_items": srs_state["total_active_items"],
        "active_roadmaps": len(roadmap_bundles),
        "inbox_count": len(inbox_files),
        "tags": ["vault/dashboard"],
    }

    lines = [
        f"# {vault_name} · 首页仪表盘",
        "",
        f"> [!info] 今日状态总览（更新于 {as_of}）",
        f"> - **全局待复习**：`{srs_state['review_due_total']}` 项（今日上限 `{srs_state['daily_review_cap']}` 项 · 共纳管 `{srs_state['total_active_items']}` 条记忆卡片）",
        f"> - **系统学习**：`{len(roadmap_bundles)}` 个活跃路线图（含 `{srs_state['roadmap_tracked_total']}` 个已习得节点）",
        f"> - **独立记忆卡片**：`{srs_state['standalone_active']}` 篇活跃 / `{srs_state['standalone_total']}` 篇纳管",
    ]
    if inbox_rel:
        lines.append(f"> - **Inbox 待整理**：`{len(inbox_files)}` 条（`{inbox_rel}/`）")
    lines.append("")

    # 1. Today's global reviews
    lines.append("## 今日全局待复习")
    lines.append("")
    if srs_state["today_reviews"]:
        lines.append(
            f"> [!warning] 今日优先复习（{len(srs_state['today_reviews'])} / 上限 {srs_state['daily_review_cap']}）"
        )
        if srs_state["deferred_reviews_count"] > 0:
            lines.append(f"> *另有 `{srs_state['deferred_reviews_count']}` 项到期卡片已按防雪崩上限顺延*")
        lines.append("")
        lines.append("| 来源 | 复习条目 | 当前保持率 | 计划日期 |")
        lines.append("| :--- | :--- | :--- | :--- |")
        for item in srs_state["today_reviews"]:
            if item.get("note_rel"):
                title_cell = wikilink_for(VAULT_ROOT / item["note_rel"], alias=item["title"], in_table=True)
            else:
                title_cell = item["title"]
            ret_pct = f"{round((item['retention'] or 0.0) * 100)}%"
            lines.append(f"| {item['source_label']} | {title_cell} | `{ret_pct}` | {item['next_review_at']} |")
        lines.append("")
    else:
        upcoming_hint = ""
        if srs_state["forecast_30d"]:
            nxt = srs_state["forecast_30d"][0]
            upcoming_hint = f"下一批复习在 **`{nxt['date']}`**（共 `{nxt['count']}` 项）。"
        lines.append(f"> [!success] 今日暂无到期复习 ✅ {upcoming_hint}")
        lines.append("")

    # 2. Active learning roadmaps
    lines.append("## 系统学习路线图")
    lines.append("")
    if roadmap_bundles:
        lines.append("| 主题 | 达标进度 | 可学 / 待复习 | 推荐下一步 | 入口 |")
        lines.append("| :--- | :--- | :--- | :--- | :--- |")
        for bundle in roadmap_bundles:
            st = bundle["state"]
            m = st["metrics"]
            tdir: Path = bundle["tdir"]
            dash_link = wikilink_for(tdir / DASHBOARD_TOPIC_FILENAME, alias="🗺️ 总览", in_table=True)
            canvas_path = tdir / CANVAS_TOPIC_FILENAME
            entry_links = dash_link
            if canvas_path.is_file():
                entry_links += " · " + wikilink_for(canvas_path, alias="🎨 Canvas", strip_md=False, in_table=True)
            nxt_txt = "已全部达标 🎉"
            if st["recommended_next"]:
                n0 = st["recommended_next"][0]
                nxt_txt = f"`{n0['code']}` {n0['title']}" + (" 🔥" if n0["on_critical_path"] else "")
            prog = f"`{progress_bar(m['target_met_nodes'], m['total_active_nodes'], width=10)}` ({m['target_met_nodes']}/{m['total_active_nodes']})"
            lines.append(
                f"| **{st['title']}** | {prog} | `{m['ready_count']}` / `{m['review_due_total']}` | {nxt_txt} | {entry_links} |"
            )
        lines.append("")
    else:
        lines.append("> 暂无学习路线图；随时告诉我你想系统学习的新主题即可立项。")
        lines.append("")

    # 3. Standalone SRS notes
    lines.append("## 遗忘曲线 · 独立笔记卡片")
    lines.append("")
    if srs_state["standalone_items"]:
        lines.append("| 笔记 | 状态 | 优先级 | 保持率 | 下次复习 | 稳定性 |")
        lines.append("| :--- | :--- | :--- | :--- | :--- | :--- |")
        for item in srs_state["standalone_items"]:
            title_cell = (
                wikilink_for(VAULT_ROOT / item["note_rel"], alias=item["title"], in_table=True)
                if item.get("note_rel")
                else f"`{item['id']}`"
            )
            ret_str = f"`{round(item['retention'] * 100)}%`" if item.get("retention") is not None else "—"
            stab_str = f"`{item['stability_days']:g}d`" if item.get("stability_days") else "—"
            lines.append(
                f"| {title_cell} | {_srs_status_badge(item)} | {_prio_badge(item['priority'])} | {ret_str} | {item['next_review_at'] or '—'} | {stab_str} |"
            )
        lines.append("")
    else:
        lines.append(
            "> 尚未纳管独立笔记。任意笔记在 Obsidian 属性中添加 `srs: true`（或与 Agent 对话要求加入复习），下次刷新即纳入全局遗忘曲线。"
        )
        lines.append("")

    # 4. 30-day review forecast
    if srs_state["forecast_30d"]:
        lines.append("> [!calendar]- 未来 30 天全局复习负荷预告")
        for day in srs_state["forecast_30d"][:14]:
            names = "、".join(it["title"] for it in day["items"][:4])
            if len(day["items"]) > 4:
                names += f" 等 {len(day['items'])} 项"
            lines.append(f"> - **`{day['date']}`**（{day['count']} 项）：{names}")
        lines.append("")

    # 5. Inbox pending items (only if inbox_dir is configured)
    if inbox_rel:
        lines.append("## Inbox 待整理")
        lines.append("")
        if inbox_files:
            for p in inbox_files[:20]:
                lines.append(f"- {wikilink_for(p, alias=p.stem)}（`{vault_rel_posix(p)}`）")
            if len(inbox_files) > 20:
                lines.append(f"- *… 另有 {len(inbox_files) - 20} 条未展开*")
            lines.append("")
        else:
            lines.append(f"> 当前 `{inbox_rel}/` 已清空 ✅")
            lines.append("")

    lines.append(
        "> *本页由 `.ops/bin/vaultctl.py build` 自动生成，请勿手改。日常在 Obsidian 中阅读与批注，进度与复习调度通过 Agent 对话推进。*"
    )
    return format_frontmatter(fm) + "\n".join(lines) + "\n"


def write_global_dashboard(
    srs_state: dict[str, Any],
    roadmap_bundles: list[dict[str, Any]],
) -> Path:
    inbox_files = list_inbox_notes()
    content = render_global_dashboard(srs_state, roadmap_bundles, inbox_files)
    out_path = VAULT_ROOT / DASHBOARD_GLOBAL_FILENAME
    out_path.write_text(content, encoding="utf-8")
    return out_path
