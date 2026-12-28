"""Learning Roadmap DAG, Mastery State Machine, D2 & Obsidian Canvas Service."""

from __future__ import annotations

import datetime as dt
import json
import os
import re
import subprocess
from collections import defaultdict, deque
from pathlib import Path
from typing import Any

import yaml

from common import (
    CANVAS_TOPIC_FILENAME,
    CODE_RE,
    DASHBOARD_GLOBAL_FILENAME,
    DASHBOARD_TOPIC_FILENAME,
    EXT_REF_RE,
    SLUG_RE,
    VAULT_ROOT,
    format_frontmatter,
    get_srs_cfg,
    interval_from_stability,
    load_config,
    next_stability,
    normalize_tags,
    parse_frontmatter,
    progress_bar,
    resolve_d2_bin,
    resolve_vault_path,
    retention_for,
    safe_filename,
    save_config,
    stable_hex_id,
    vault_rel_posix,
    wikilink_for,
)
from srs import append_srs_event

NAV_START = "<!-- learnings:nav:start -->"
NAV_END = "<!-- learnings:nav:end -->"

LEVEL_NAMES = {
    0: ("unseen", "未习得", "○○○"),
    1: ("familiar", "认知", "●○○"),
    2: ("proficient", "应用", "●●○"),
    3: ("mastered", "精通", "●●●"),
}


def discover_vault_roadmaps() -> dict[str, Path]:
    found: dict[str, Path] = {}
    for dirpath, dirnames, _ in os.walk(VAULT_ROOT):
        cur = Path(dirpath).resolve()
        if ".roadmap" in dirnames:
            cand = cur / ".roadmap" / "roadmap.yaml"
            if cand.is_file():
                try:
                    with cand.open("r", encoding="utf-8") as fh:
                        meta = yaml.safe_load(fh) or {}
                    slug = str(meta.get("topic", ""))
                    if slug:
                        found[slug] = cur
                except Exception:
                    pass
        dirnames[:] = [d for d in dirnames if not d.startswith(".")]
    return found


def all_roadmap_dirs() -> dict[str, Path]:
    cfg = load_config()
    result: dict[str, Path] = {}
    for slug, entry in (cfg.get("roadmaps") or {}).items():
        raw_p = entry["path"] if isinstance(entry, dict) else str(entry)
        result[slug] = resolve_vault_path(raw_p)
    for slug, p in discover_vault_roadmaps().items():
        result.setdefault(slug, p)
    return result


def resolve_topic_dir(slug: str) -> Path:
    rmap = all_roadmap_dirs()
    if slug in rmap:
        return rmap[slug]
    raise FileNotFoundError(f"Roadmap topic {slug!r} not found in .ops/config.yaml or vault.")


def roadmap_file(tdir: Path) -> Path:
    return tdir / ".roadmap" / "roadmap.yaml"


def events_file(tdir: Path) -> Path:
    return tdir / ".roadmap" / "events.jsonl"


def state_file(tdir: Path) -> Path:
    return tdir / ".roadmap" / "state.json"


def d2_root_dir(tdir: Path) -> Path:
    return tdir / ".roadmap" / "d2"


def assets_root_dir(tdir: Path) -> Path:
    return tdir / "assets"


def load_roadmap(slug: str) -> tuple[dict[str, Any], Path]:
    tdir = resolve_topic_dir(slug)
    path = roadmap_file(tdir)
    if not path.is_file():
        raise FileNotFoundError(f"Roadmap not found: {path}")
    with path.open("r", encoding="utf-8") as fh:
        data = yaml.safe_load(fh)
    if not isinstance(data, dict):
        raise ValueError(f"Invalid YAML root in {path}")
    return data, tdir


def save_roadmap(tdir: Path, data: dict[str, Any]) -> None:
    path = roadmap_file(tdir)
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as fh:
        yaml.safe_dump(
            data,
            fh,
            allow_unicode=True,
            sort_keys=False,
            default_flow_style=False,
            width=100,
        )


def append_topic_event(tdir: Path, event: dict[str, Any]) -> None:
    path = events_file(tdir)
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "timestamp": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
        **event,
    }
    with path.open("a", encoding="utf-8") as fh:
        fh.write(json.dumps(payload, ensure_ascii=False) + "\n")


def effective_level(node: dict[str, Any]) -> int:
    override = node.get("status_override")
    if override == "waived":
        return int(node.get("waived_level", 2))
    if override == "pruned":
        return 0
    return int(node.get("level", 0))


def is_pruned(node: dict[str, Any]) -> bool:
    return node.get("status_override") == "pruned"


def default_note_relpath(node: dict[str, Any]) -> str:
    return f"notes/{node['code']}-{safe_filename(node['title'])}.md"


def resolve_note_relpath(tdir: Path, node: dict[str, Any]) -> str | None:
    candidates: list[str] = []
    if node.get("note"):
        candidates.append(str(node["note"]))
    ev = node.get("evidence")
    if isinstance(ev, str) and ev.endswith(".md"):
        candidates.append(ev)
    candidates.append(default_note_relpath(node))
    candidates.append(f"notes/{node['id']}.md")

    seen: set[str] = set()
    for rel in candidates:
        if rel in seen:
            continue
        seen.add(rel)
        if (tdir / rel).is_file():
            return Path(rel).as_posix()
    return None


def status_badge(st: dict[str, Any]) -> str:
    derived = st["derived_state"]
    lvl = st["level"]
    dots = LEVEL_NAMES[lvl][2]
    if derived == "locked":
        badge = f"🔒 {dots}"
    elif derived == "ready":
        badge = "▶ 可学"
    elif derived == "familiar":
        badge = f"L1 认知 {dots}"
    elif derived == "proficient":
        badge = f"L2 应用 {dots}"
    elif derived == "mastered":
        badge = f"L3 精通 {dots}"
    elif derived == "waived":
        badge = f"◎ 豁免 (L{st['effective_level']})"
    elif derived == "pruned":
        badge = "⊘ 已剪枝"
    else:
        badge = derived
    if st["review_due"]:
        return f"⏰ 待复习 | {badge}"
    return badge


def d2_quote(text: str) -> str:
    escaped = text.replace("\\", "\\\\").replace('"', '\\"').replace("\n", "\\n")
    return f'"{escaped}"'


def d2_ident(raw: str) -> str:
    return re.sub(r"[^a-z0-9_]", "_", raw.lower())


def wrap_label(text: str, max_units: int = 12) -> str:
    def char_w(ch: str) -> float:
        return 1.0 if ord(ch) > 127 else 0.55

    total = sum(char_w(c) for c in text)
    if total <= max_units:
        return text
    if total <= max_units * 1.45:
        target = total / 2.0
        best_idx = None
        best_diff = 1e9
        acc = 0.0
        for i, ch in enumerate(text[:-1]):
            acc += char_w(ch)
            bonus = -2.2 if ch in "：:" else (-0.8 if ch in " 、/" else 0.0)
            diff = abs(acc - target) + bonus
            if acc >= 2.0 and (total - acc) >= 2.0 and diff < best_diff:
                best_diff = diff
                best_idx = i + 1
        if best_idx is not None:
            return f"{text[:best_idx].rstrip()}\n{text[best_idx:].lstrip()}"

    lines: list[str] = []
    cur = ""
    cur_w = 0.0
    for ch in text:
        w = char_w(ch)
        if cur and cur_w + w > max_units:
            lines.append(cur.rstrip())
            cur = "" if ch == " " else ch
            cur_w = 0.0 if ch == " " else w
        else:
            cur += ch
            cur_w += w
    if cur.strip():
        lines.append(cur.strip())
    if len(lines) >= 2 and sum(char_w(c) for c in lines[-1]) <= 1.2:
        lines[-2] = lines[-2] + lines[-1]
        lines.pop()
    return "\n".join(lines)


def find_cycle(nodes: list[str], adj: dict[str, list[str]]) -> list[str] | None:
    color: dict[str, int] = {n: 0 for n in nodes}
    parent: dict[str, str | None] = {}

    def dfs(u: str) -> list[str] | None:
        color[u] = 1
        for v in adj.get(u, []):
            if v not in color:
                continue
            if color[v] == 1:
                cycle = [v]
                cur = u
                while cur != v and cur is not None:
                    cycle.append(cur)
                    cur = parent.get(cur)
                cycle.append(v)
                cycle.reverse()
                return cycle
            if color[v] == 0:
                parent[v] = u
                found = dfs(v)
                if found:
                    return found
        color[u] = 2
        return None

    for n in nodes:
        if color[n] == 0:
            found = dfs(n)
            if found:
                return found
    return None


def validate_roadmap(data: dict[str, Any]) -> tuple[list[str], list[str]]:
    errors: list[str] = []
    warnings: list[str] = []

    for key in ("schema_version", "topic", "goal", "stages", "nodes", "edges"):
        if key not in data:
            errors.append(f"Missing required top-level key: {key}")
    if errors:
        return errors, warnings

    if not SLUG_RE.match(str(data["topic"])):
        errors.append(f"Invalid topic slug: {data['topic']!r}")

    target_level = int(data.get("target_level", 2))
    if target_level not in (1, 2, 3):
        errors.append(f"Invalid target_level: {target_level} (must be 1, 2, or 3)")

    stages = data.get("stages") or []
    stage_ids: set[str] = set()
    for st in stages:
        sid = str(st.get("id", ""))
        if not SLUG_RE.match(sid):
            errors.append(f"Invalid stage id: {sid!r}")
        if sid in stage_ids:
            errors.append(f"Duplicate stage id: {sid}")
        stage_ids.add(sid)

    nodes = data.get("nodes") or []
    node_map: dict[str, dict[str, Any]] = {}
    code_set: set[str] = set()
    for node in nodes:
        nid = str(node.get("id", ""))
        if not SLUG_RE.match(nid):
            errors.append(f"Invalid node id: {nid!r}")
        if nid in node_map:
            errors.append(f"Duplicate node id: {nid}")
        node_map[nid] = node

        code = str(node.get("code", ""))
        if not CODE_RE.match(code):
            errors.append(f"Node {nid}: invalid code {code!r} (expected e.g. N01)")
        elif code in code_set:
            errors.append(f"Duplicate node code: {code}")
        code_set.add(code)

        if node.get("stage") not in stage_ids:
            errors.append(f"Node {nid}: unknown stage {node.get('stage')!r}")

        lvl = int(node.get("level", 0))
        if lvl not in (0, 1, 2, 3):
            errors.append(f"Node {nid}: invalid level {lvl} (must be 0..3)")

        override = node.get("status_override")
        if override not in (None, "waived", "pruned"):
            errors.append(f"Node {nid}: invalid status_override {override!r}")

        est = node.get("est_hours")
        if est is None or float(est) <= 0:
            errors.append(f"Node {nid}: est_hours must be > 0")
        elif float(est) > 4.0:
            warnings.append(f"Node {nid}: est_hours={est}h exceeds 4h; consider splitting")
        elif float(est) < 0.25:
            warnings.append(f"Node {nid}: est_hours={est}h is very small (<0.25h)")

        if lvl >= 1 and not override and not node.get("evidence"):
            warnings.append(f"Node {nid}: level={lvl} has no evidence recorded")
        if override == "waived" and not node.get("override_reason"):
            warnings.append(f"Node {nid}: waived without override_reason")
        if node.get("stability_days") is not None and float(node["stability_days"]) <= 0:
            errors.append(f"Node {nid}: stability_days must be > 0")

    for gid in data.get("goal_nodes") or []:
        if gid not in node_map:
            errors.append(f"goal_nodes references unknown node: {gid}")

    edges = data.get("edges") or []
    seen_pairs: set[tuple[str, str]] = set()
    hard_adj: dict[str, list[str]] = defaultdict(list)
    hard_edge_min: dict[tuple[str, str], int] = {}
    all_adj: dict[str, list[str]] = defaultdict(list)
    in_deg_all: dict[str, int] = {nid: 0 for nid in node_map}
    out_deg_all: dict[str, int] = {nid: 0 for nid in node_map}

    for idx, edge in enumerate(edges):
        src = str(edge.get("from", ""))
        dst = str(edge.get("to", ""))
        etype = str(edge.get("type", "hard"))
        if etype not in ("hard", "soft"):
            errors.append(f"Edge #{idx} ({src}->{dst}): invalid type {etype!r}")

        src_ext = bool(EXT_REF_RE.match(src))
        if not src_ext and src not in node_map:
            errors.append(f"Edge #{idx}: unknown 'from' node {src!r}")
        elif src_ext:
            warnings.append(f"Edge #{idx}: external dependency reference {src!r}")
        if dst not in node_map:
            errors.append(f"Edge #{idx}: unknown 'to' node {dst!r}")
        if src == dst:
            errors.append(f"Edge #{idx}: self-loop on {src!r}")
        if (src, dst) in seen_pairs:
            errors.append(f"Duplicate edge: {src} -> {dst}")
        seen_pairs.add((src, dst))

        min_lvl = int(edge.get("min_level", 2 if etype == "hard" else 1))
        if min_lvl not in (1, 2, 3):
            errors.append(f"Edge #{idx} ({src}->{dst}): invalid min_level {min_lvl}")

        if not src_ext and src in node_map and dst in node_map:
            all_adj[src].append(dst)
            out_deg_all[src] += 1
            in_deg_all[dst] += 1
            if etype == "hard":
                hard_adj[src].append(dst)
                hard_edge_min[(src, dst)] = min_lvl

    node_ids = list(node_map.keys())
    hard_cycle = find_cycle(node_ids, hard_adj)
    if hard_cycle:
        errors.append("Cycle detected in hard edges: " + " -> ".join(hard_cycle))
    else:
        soft_cycle = find_cycle(node_ids, all_adj)
        if soft_cycle:
            warnings.append("Cycle detected when including soft edges: " + " -> ".join(soft_cycle))

        reach_cache: dict[str, set[str]] = {}

        def reachable_from(start: str) -> set[str]:
            if start in reach_cache:
                return reach_cache[start]
            visited: set[str] = set()
            q = deque(hard_adj.get(start, []))
            while q:
                cur = q.popleft()
                if cur in visited:
                    continue
                visited.add(cur)
                for nxt in hard_adj.get(cur, []):
                    if nxt not in visited:
                        q.append(nxt)
            reach_cache[start] = visited
            return visited

        for (u, v), m in hard_edge_min.items():
            for w in hard_adj.get(u, []):
                if w == v:
                    continue
                if hard_edge_min.get((u, w), 0) >= m and v in reachable_from(w):
                    warnings.append(
                        f"Transitive redundant hard edge: {u} -> {v} (min L{m}) already implied via {u} -> {w} ->* {v}"
                    )
                    break

    if len(node_ids) > 1:
        for nid in node_ids:
            if in_deg_all[nid] == 0 and out_deg_all[nid] == 0:
                warnings.append(f"Isolated node with no edges: {nid}")

    for (u, v), m in hard_edge_min.items():
        if is_pruned(node_map[u]) or is_pruned(node_map[v]):
            continue
        if int(node_map[v].get("level", 0)) >= 1 and effective_level(node_map[u]) < m:
            warnings.append(
                f"Prerequisite mismatch: {v} is at L{node_map[v].get('level', 0)} while hard parent {u} is only effective L{effective_level(node_map[u])} (< L{m})"
            )

    return errors, warnings


def compute_state(data: dict[str, Any], as_of: dt.date) -> dict[str, Any]:
    cfg = get_srs_cfg(data.get("review"))
    target_level = int(data.get("target_level", 2))
    stages = data.get("stages") or []
    stage_order = {s["id"]: idx for idx, s in enumerate(stages)}
    nodes = data.get("nodes") or []
    node_map = {n["id"]: n for n in nodes}
    edges = data.get("edges") or []

    hard_parents: dict[str, list[tuple[str, int]]] = defaultdict(list)
    hard_children: dict[str, list[tuple[str, int]]] = defaultdict(list)
    soft_parents: dict[str, list[str]] = defaultdict(list)
    for e in edges:
        src, dst = e["from"], e["to"]
        if EXT_REF_RE.match(src):
            continue
        etype = e.get("type", "hard")
        if etype == "hard":
            ml = int(e.get("min_level", 2))
            hard_parents[dst].append((src, ml))
            hard_children[src].append((dst, ml))
        else:
            soft_parents[dst].append(src)

    in_deg = {n["id"]: len(hard_parents[n["id"]]) for n in nodes}
    q = deque(sorted([nid for nid, d in in_deg.items() if d == 0], key=lambda nid: node_map[nid]["code"]))
    topo: list[str] = []
    while q:
        u = q.popleft()
        topo.append(u)
        for v, _ in hard_children[u]:
            in_deg[v] -= 1
            if in_deg[v] == 0:
                q.append(v)

    downstream: dict[str, set[str]] = {}
    for u in reversed(topo):
        ds: set[str] = set()
        for v, _ in hard_children[u]:
            if not is_pruned(node_map[v]):
                ds.add(v)
                ds.update(downstream.get(v, set()))
        downstream[u] = ds

    goal_nodes = set(data.get("goal_nodes") or [])
    if not goal_nodes:
        goal_nodes = {n["id"] for n in nodes if not hard_children[n["id"]] and not is_pruned(n)}

    def rem_hours(nid: str) -> float:
        n = node_map[nid]
        if is_pruned(n):
            return 0.0
        eff = effective_level(n)
        if eff >= target_level:
            return 0.0
        return round(float(n["est_hours"]) * (target_level - eff) / target_level, 2)

    dp_cost: dict[str, float] = {}
    dp_next: dict[str, str | None] = {}
    for u in reversed(topo):
        valid_children = [v for v, _ in hard_children[u] if not is_pruned(node_map[v])]
        if not valid_children:
            dp_cost[u] = rem_hours(u) if u in goal_nodes else 0.0
            dp_next[u] = None
        else:
            best_v = max(valid_children, key=lambda v: dp_cost.get(v, 0.0))
            if dp_cost.get(best_v, 0.0) > 0 or best_v in goal_nodes:
                dp_cost[u] = rem_hours(u) + dp_cost.get(best_v, 0.0)
                dp_next[u] = best_v
            else:
                dp_cost[u] = rem_hours(u) if u in goal_nodes else 0.0
                dp_next[u] = None

    critical_path: list[str] = []
    if topo:
        roots_with_cost = [u for u in topo if not hard_parents[u] and not is_pruned(node_map[u])]
        if roots_with_cost:
            cur: str | None = max(roots_with_cost, key=lambda u: dp_cost.get(u, 0.0))
            while cur is not None:
                critical_path.append(cur)
                cur = dp_next.get(cur)
    critical_set = set(critical_path)

    node_states: dict[str, dict[str, Any]] = {}
    due_candidates: list[dict[str, Any]] = []
    ready_nodes: list[dict[str, Any]] = []
    upgrade_candidates: list[dict[str, Any]] = []
    forecast_map: dict[str, list[dict[str, str]]] = defaultdict(list)
    today_str = as_of.isoformat()
    horizon_end = as_of + dt.timedelta(days=30)

    for n in nodes:
        nid = n["id"]
        override = n.get("status_override")
        lvl = int(n.get("level", 0))
        eff = effective_level(n)

        unmet: list[dict[str, Any]] = []
        for pid, min_lvl in hard_parents[nid]:
            if is_pruned(node_map[pid]):
                continue
            p_eff = effective_level(node_map[pid])
            if p_eff < min_lvl:
                unmet.append({"id": pid, "code": node_map[pid]["code"], "need": min_lvl, "have": p_eff})

        if override == "pruned":
            derived = "pruned"
        elif override == "waived":
            derived = "waived"
        elif lvl >= 1:
            derived = LEVEL_NAMES[lvl][0]
        elif unmet:
            derived = "locked"
        else:
            derived = "ready"

        next_rev = n.get("next_review_at")
        ret = retention_for(n.get("stability_days"), n.get("last_reviewed_at"), as_of)
        review_due = False
        if derived in ("familiar", "proficient", "mastered") and next_rev:
            rev_date = dt.date.fromisoformat(next_rev)
            review_due = rev_date <= as_of
            if as_of <= rev_date <= horizon_end:
                forecast_map[next_rev].append({"id": nid, "code": n["code"], "title": n["title"]})
            elif rev_date < as_of:
                forecast_map[today_str].append({"id": nid, "code": n["code"], "title": f"{n['title']} (逾期)"})

        st = {
            "id": nid,
            "code": n["code"],
            "title": n["title"],
            "stage": n["stage"],
            "level": lvl,
            "level_label": LEVEL_NAMES[lvl][1],
            "effective_level": eff,
            "derived_state": derived,
            "review_due": review_due,
            "retention": ret,
            "stability_days": n.get("stability_days"),
            "next_review_at": next_rev,
            "last_reviewed_at": n.get("last_reviewed_at"),
            "review_count": int(n.get("review_count", 0)),
            "est_hours": float(n["est_hours"]),
            "remaining_hours_to_target": rem_hours(nid),
            "downstream_count": len(downstream.get(nid, set())),
            "on_critical_path": nid in critical_set,
            "unmet_prereqs": unmet,
            "soft_parents": soft_parents[nid],
            "exit_criteria": n.get("exit_criteria") or {},
            "summary": n.get("summary", ""),
        }
        node_states[nid] = st

        if review_due:
            due_candidates.append(st)
        if derived == "ready":
            ready_nodes.append(st)
        elif derived in ("familiar", "proficient") and lvl < target_level and not unmet:
            upgrade_candidates.append(st)

    due_candidates.sort(
        key=lambda x: (
            x["retention"] if x["retention"] is not None else 0.0,
            -x["downstream_count"],
            x["level"],
            x["code"],
        )
    )
    cap = cfg["daily_review_cap"]
    today_reviews = due_candidates[:cap]
    deferred_reviews = due_candidates[cap:]

    ready_nodes.sort(
        key=lambda x: (
            0 if x["on_critical_path"] else 1,
            -x["downstream_count"],
            stage_order.get(x["stage"], 99),
            x["code"],
        )
    )
    upgrade_candidates.sort(
        key=lambda x: (
            0 if x["on_critical_path"] else 1,
            -x["downstream_count"],
            x["level"],
            x["code"],
        )
    )

    active_nodes = [s for s in node_states.values() if s["derived_state"] != "pruned"]
    stage_stats = []
    for st in stages:
        snodes = [s for s in active_nodes if s["stage"] == st["id"]]
        stage_stats.append(
            {
                "id": st["id"],
                "code": st.get("code", ""),
                "title": st["title"],
                "total": len(snodes),
                "started": sum(1 for s in snodes if s["effective_level"] >= 1),
                "target_met": sum(1 for s in snodes if s["effective_level"] >= target_level),
                "ready": sum(1 for s in snodes if s["derived_state"] == "ready"),
                "review_due": sum(1 for s in snodes if s["review_due"]),
                "est_hours_total": round(sum(s["est_hours"] for s in snodes), 1),
            }
        )

    level_counts = {f"L{k}": sum(1 for s in active_nodes if s["effective_level"] == k) for k in range(4)}
    metrics = {
        "as_of": today_str,
        "target_level": target_level,
        "total_active_nodes": len(active_nodes),
        "total_pruned_nodes": len(node_states) - len(active_nodes),
        "level_distribution": level_counts,
        "target_met_nodes": sum(1 for s in active_nodes if s["effective_level"] >= target_level),
        "ready_count": len(ready_nodes),
        "locked_count": sum(1 for s in active_nodes if s["derived_state"] == "locked"),
        "review_due_total": len(due_candidates),
        "waived_count": sum(1 for s in active_nodes if s["derived_state"] == "waived"),
        "total_est_hours": round(sum(s["est_hours"] for s in active_nodes), 1),
        "remaining_hours_to_target": round(sum(s["remaining_hours_to_target"] for s in active_nodes), 1),
    }

    forecast_30d = [
        {"date": d, "count": len(items), "nodes": items}
        for d, items in sorted(forecast_map.items())
    ]

    return {
        "topic": data["topic"],
        "title": data.get("title", data["topic"]),
        "goal": data.get("goal", ""),
        "metrics": metrics,
        "stages": stage_stats,
        "critical_path": [
            {"id": nid, "code": node_states[nid]["code"], "title": node_states[nid]["title"]}
            for nid in critical_path
        ],
        "today_reviews": today_reviews,
        "deferred_reviews_count": len(deferred_reviews),
        "recommended_next": ready_nodes[:3],
        "upgrade_candidates": upgrade_candidates[:3],
        "forecast_30d": forecast_30d,
        "nodes": node_states,
    }


def load_all_roadmap_bundles(as_of: dt.date) -> list[dict[str, Any]]:
    bundles: list[dict[str, Any]] = []
    for slug, tdir in sorted(all_roadmap_dirs().items()):
        rpath = roadmap_file(tdir)
        if not rpath.is_file():
            continue
        with rpath.open("r", encoding="utf-8") as fh:
            data = yaml.safe_load(fh)
        state = compute_state(data, as_of)
        note_rel_map = {n["id"]: resolve_note_relpath(tdir, n) for n in data["nodes"]}
        bundles.append(
            {
                "slug": slug,
                "tdir": tdir,
                "data": data,
                "state": state,
                "note_rel_map": note_rel_map,
            }
        )
    return bundles


def all_roadmap_note_vault_rels() -> tuple[set[str], set[Path]]:
    note_rels: set[str] = set()
    dirs: set[Path] = set()
    for _, tdir in all_roadmap_dirs().items():
        dirs.add(tdir.resolve())
        rpath = roadmap_file(tdir)
        if not rpath.is_file():
            continue
        with rpath.open("r", encoding="utf-8") as fh:
            data = yaml.safe_load(fh) or {}
        for n in data.get("nodes") or []:
            rel = resolve_note_relpath(tdir, n)
            if rel:
                note_rels.add(vault_rel_posix(tdir / rel))
    return note_rels, dirs


def find_roadmap_node_by_ref(ref: str) -> tuple[str, str] | None:
    """Resolve `<topic>/<node-id>` or a vault-relative note path to `(slug, node_id)`."""
    if "/" in ref and not ref.endswith(".md"):
        slug, nid = ref.split("/", 1)
        rmap = all_roadmap_dirs()
        if slug in rmap:
            data, _ = load_roadmap(slug)
            if any(n["id"] == nid for n in data.get("nodes") or []):
                return slug, nid

    try:
        resolved = resolve_vault_path(ref)
        target_rel = vault_rel_posix(resolved)
    except Exception:
        target_rel = ref

    for slug, tdir in all_roadmap_dirs().items():
        rpath = roadmap_file(tdir)
        if not rpath.is_file():
            continue
        with rpath.open("r", encoding="utf-8") as fh:
            data = yaml.safe_load(fh) or {}
        for n in data.get("nodes") or []:
            rel = resolve_note_relpath(tdir, n)
            if rel and vault_rel_posix(tdir / rel) == target_rel:
                return slug, n["id"]
    return None


# ---------------------------------------------------------------------------
# D2 Rendering
# ---------------------------------------------------------------------------


def node_style_block(st: dict[str, Any], include_summary: bool = False) -> tuple[str, str]:
    derived = st["derived_state"]
    badge = status_badge(st)
    fill, stroke, font_color = "#F4F5F7", "#CBD5E1", "#475569"
    stroke_width, stroke_dash = 2, 0

    if derived == "locked":
        fill, stroke, font_color, stroke_dash = "#F4F5F7", "#CBD5E1", "#64748B", 4
    elif derived == "ready":
        fill, stroke, font_color, stroke_width = "#EFF6FF", "#2563EB", "#1E3A8A", 3
    elif derived == "familiar":
        fill, stroke, font_color = "#FEF9C3", "#CA8A04", "#713F12"
    elif derived == "proficient":
        fill, stroke, font_color = "#CCFBF1", "#0D9488", "#134E4A"
    elif derived == "mastered":
        fill, stroke, font_color, stroke_width = "#14532D", "#166534", "#FFFFFF", 3
    elif derived == "waived":
        fill, stroke, font_color = "#F3E8FF", "#9333EA", "#581C87"
    elif derived == "pruned":
        fill, stroke, font_color, stroke_dash = "#F8FAFC", "#E2E8F0", "#94A3B8", 3

    if st["review_due"]:
        stroke = "#DC2626"
        stroke_width = 4

    lines = [f"{st['code']}  {badge}", wrap_label(st["title"], max_units=12)]
    if include_summary:
        lines.append(f"约 {st['est_hours']:g}h")
    label = "\n".join(lines)

    style_lines = [
        f"style.fill: {d2_quote(fill)}",
        f"style.stroke: {d2_quote(stroke)}",
        f"style.font-color: {d2_quote(font_color)}",
        f"style.stroke-width: {stroke_width}",
        "style.border-radius: 10",
        "style.font-size: 16",
    ]
    if stroke_dash:
        style_lines.append(f"style.stroke-dash: {stroke_dash}")
    return label, "\n".join(style_lines)


def legend_d2() -> str:
    return (
        'legend: "图例：🔒未解锁  ▶可学  ●○○ L1认知  ●●○ L2应用  ●●● L3精通  ⏰待复习\\n实线=硬依赖（默认L2，标L1/L3为特例）  虚线=软依赖" {\n'
        "  shape: text\n"
        "  style.font-size: 13\n"
        '  style.font-color: "#475569"\n'
        "}\n"
    )


def render_overview_d2(data: dict[str, Any], state: dict[str, Any]) -> str:
    m = state["metrics"]
    header_text = (
        f"{state['title']} · 学习总览\n"
        f"目标 L{m['target_level']}  |  达标 {m['target_met_nodes']}/{m['total_active_nodes']}"
        f"  |  可学 {m['ready_count']}  |  待复习 {m['review_due_total']}"
        f"  |  总计约 {m['total_est_hours']:g}h"
    )
    lines = [
        "direction: down",
        "vars: {",
        "  d2-config: {",
        "    pad: 24",
        "  }",
        "}",
        f"header: {d2_quote(header_text)} {{",
        "  shape: text",
        "  style.font-size: 20",
        "  style.bold: true",
        '  style.font-color: "#0F172A"',
        "}",
        "",
    ]
    stages_map = {s["id"]: s for s in state["stages"]}
    node_to_stage = {n["id"]: n["stage"] for n in data["nodes"]}

    for idx, st in enumerate(data["stages"]):
        info = stages_map[st["id"]]
        key = d2_ident(st["id"])
        if info["target_met"] == info["total"] and info["total"] > 0:
            fill, stroke, fcol, status_tag = "#14532D", "#166534", "#FFFFFF", "已达标"
        elif info["review_due"] > 0:
            fill, stroke, fcol, status_tag = "#FEF2F2", "#DC2626", "#7F1D1D", f"待复习 {info['review_due']}"
        elif info["started"] > 0:
            fill, stroke, fcol, status_tag = "#CCFBF1", "#0D9488", "#134E4A", "学习中"
        elif info["ready"] > 0:
            fill, stroke, fcol, status_tag = "#EFF6FF", "#2563EB", "#1E3A8A", f"可学 {info['ready']}"
        else:
            fill, stroke, fcol, status_tag = "#F4F5F7", "#CBD5E1", "#64748B", "待解锁"

        lbl = (
            f"{st.get('code', f'S{idx+1}')} · {status_tag}\n"
            f"{st['title']}\n"
            f"{info['target_met']}/{info['total']} 达标 · 约 {info['est_hours_total']:g}h"
        )
        lines.extend(
            [
                f"{key}: {d2_quote(lbl)} {{",
                f"  style.fill: {d2_quote(fill)}",
                f"  style.stroke: {d2_quote(stroke)}",
                f"  style.font-color: {d2_quote(fcol)}",
                "  style.stroke-width: 3",
                "  style.border-radius: 12",
                "  style.font-size: 18",
                "}",
            ]
        )
        if idx == 0:
            lines.append(f"header -> {key}: {{style.opacity: 0}}")

    edge_counts: dict[tuple[str, str], int] = defaultdict(int)
    for e in data["edges"]:
        if e.get("type", "hard") != "hard" or EXT_REF_RE.match(e["from"]):
            continue
        ss, ds = node_to_stage[e["from"]], node_to_stage[e["to"]]
        if ss != ds:
            edge_counts[(ss, ds)] += 1

    lines.append("")
    for (ss, ds), cnt in sorted(edge_counts.items()):
        lines.append(
            f"{d2_ident(ss)} -> {d2_ident(ds)}: {d2_quote(f'{cnt} 条前置')} {{\n"
            '  style.stroke: "#475569"\n'
            "  style.stroke-width: 2\n"
            "  style.font-size: 14\n"
            "}"
        )

    if data["stages"]:
        last_key = d2_ident(data["stages"][-1]["id"])
        lines.extend(["", legend_d2(), f"{last_key} -> legend: {{style.opacity: 0}}"])
    return "\n".join(lines) + "\n"


def render_stage_d2(data: dict[str, Any], state: dict[str, Any], stage: dict[str, Any]) -> str:
    sid = stage["id"]
    stage_nodes = [n for n in data["nodes"] if n["stage"] == sid]
    stage_node_ids = {n["id"] for n in stage_nodes}
    nstates = state["nodes"]

    inline_ext: dict[str, list[str]] = defaultdict(list)
    for e in data["edges"]:
        if e["to"] in stage_node_ids and e["from"] not in stage_node_ids and not EXT_REF_RE.match(e["from"]):
            pst = nstates[e["from"]]
            etype = e.get("type", "hard")
            ml = int(e.get("min_level", 2 if etype == "hard" else 1))
            tag = f"{pst['code']}(参考)" if etype == "soft" else (f"{pst['code']}(L{ml})" if ml != 2 else pst["code"])
            inline_ext[e["to"]].append(tag)

    sinfo = next(s for s in state["stages"] if s["id"] == sid)
    header_text = f"{stage.get('code', '')} · {stage['title']} ({sinfo['target_met']}/{sinfo['total']} 达标)"
    lines = [
        "direction: down",
        "vars: {",
        "  d2-config: {",
        "    pad: 24",
        "  }",
        "}",
        f"header: {d2_quote(header_text)} {{",
        "  shape: text",
        "  style.font-size: 24",
        "  style.bold: true",
        '  style.font-color: "#0F172A"',
        "}",
        "",
    ]

    for n in stage_nodes:
        st = nstates[n["id"]]
        lbl, style = node_style_block(st, include_summary=True)
        if inline_ext.get(n["id"]):
            lbl += "\n前置: " + " ".join(sorted(inline_ext[n["id"]]))
        lines.append(f"{d2_ident(n['id'])}: {d2_quote(lbl)} {{")
        lines.extend(f"  {sline}" for sline in style.splitlines())
        lines.append("}")

    if stage_nodes:
        lines.append(f"header -> {d2_ident(stage_nodes[0]['id'])}: {{style.opacity: 0}}")

    lines.append("")
    has_intra = False
    for e in data["edges"]:
        if e["from"] in stage_node_ids and e["to"] in stage_node_ids:
            has_intra = True
            etype = e.get("type", "hard")
            ml = int(e.get("min_level", 2 if etype == "hard" else 1))
            elbl = "" if (etype == "hard" and ml == 2) else (f"L{ml}" if etype == "hard" else "参考")
            lbl_part = f": {d2_quote(elbl)}" if elbl else ""
            if etype == "soft":
                lines.append(
                    f"{d2_ident(e['from'])} -> {d2_ident(e['to'])}{lbl_part} {{\n"
                    '  style.stroke: "#94A3B8"\n'
                    "  style.stroke-dash: 4\n"
                    "  style.font-size: 13\n"
                    "}"
                )
            else:
                stroke = "#991B1B" if ml == 3 else "#334155"
                lines.append(
                    f"{d2_ident(e['from'])} -> {d2_ident(e['to'])}{lbl_part} {{\n"
                    f'  style.stroke: "{stroke}"\n'
                    "  style.stroke-width: 2\n"
                    "  style.font-size: 13\n"
                    "}"
                )

    intra_in = {n["id"]: 0 for n in stage_nodes}
    for e in data["edges"]:
        if e["from"] in stage_node_ids and e["to"] in stage_node_ids:
            intra_in[e["to"]] += 1
    roots = [n["id"] for n in stage_nodes if intra_in[n["id"]] == 0]
    if len(roots) >= 4 and not has_intra:
        for a, b in zip(roots, roots[1:]):
            lines.append(f"{d2_ident(a)} -> {d2_ident(b)}: {{style.opacity: 0}}")

    lines.extend(["", legend_d2()])
    if stage_nodes:
        lines.append(f"{d2_ident(stage_nodes[-1]['id'])} -> legend: {{style.opacity: 0}}")
    return "\n".join(lines) + "\n"


def render_full_d2(data: dict[str, Any], state: dict[str, Any]) -> str:
    nstates = state["nodes"]
    m = state["metrics"]
    header_text = (
        f"{state['title']} · 完整技能树 DAG\n"
        f"目标 L{m['target_level']}  |  达标 {m['target_met_nodes']}/{m['total_active_nodes']}"
        f"  |  总计约 {m['total_est_hours']:g}h"
    )
    lines = [
        "direction: down",
        "vars: {",
        "  d2-config: {",
        "    pad: 24",
        "  }",
        "}",
        f"header: {d2_quote(header_text)} {{",
        "  shape: text",
        "  style.font-size: 22",
        "  style.bold: true",
        '  style.font-color: "#0F172A"',
        "}",
        "",
    ]
    stage_tint = {0: "#F8FAFC", 1: "#F0FDF4", 2: "#EFF6FF", 3: "#FFFBEB", 4: "#FAF5FF"}
    first_node_key, last_node_key = None, None
    for s_idx, st in enumerate(data["stages"]):
        sc = st.get("code", "")
        tint = stage_tint.get(s_idx % 5, "#F8FAFC")
        for n in data["nodes"]:
            if n["stage"] != st["id"]:
                continue
            nkey = d2_ident(n["id"])
            first_node_key = first_node_key or nkey
            last_node_key = nkey
            lbl, style = node_style_block(nstates[n["id"]], include_summary=False)
            lines.append(f"{nkey}: {d2_quote(f'[{sc}] ' + lbl)} {{")
            for sline in style.splitlines():
                if sline.startswith("style.fill:") and nstates[n["id"]]["derived_state"] == "locked":
                    lines.append(f'  style.fill: "{tint}"')
                else:
                    lines.append(f"  {sline}")
            lines.append("}")
    lines.append("")
    if first_node_key:
        lines.append(f"header -> {first_node_key}: {{style.opacity: 0}}")

    for e in data["edges"]:
        if EXT_REF_RE.match(e["from"]):
            continue
        etype = e.get("type", "hard")
        ml = int(e.get("min_level", 2 if etype == "hard" else 1))
        elbl = "" if (etype == "hard" and ml == 2) else (f"L{ml}" if etype == "hard" else "参考")
        lbl_part = f": {d2_quote(elbl)}" if elbl else ""
        if etype == "soft":
            lines.append(
                f"{d2_ident(e['from'])} -> {d2_ident(e['to'])}{lbl_part} {{\n"
                '  style.stroke: "#94A3B8"\n'
                "  style.stroke-dash: 4\n"
                "  style.font-size: 12\n"
                "}"
            )
        else:
            stroke = "#991B1B" if ml == 3 else "#475569"
            lines.append(
                f"{d2_ident(e['from'])} -> {d2_ident(e['to'])}{lbl_part} {{\n"
                f'  style.stroke: "{stroke}"\n'
                "  style.stroke-width: 2\n"
                "  style.font-size: 12\n"
                "}"
            )

    lines.extend(["", legend_d2()])
    if last_node_key:
        lines.append(f"{last_node_key} -> legend: {{style.opacity: 0}}")
    return "\n".join(lines) + "\n"


def render_focus_d2(data: dict[str, Any], state: dict[str, Any], target_id: str) -> str:
    nstates = state["nodes"]
    parents: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for e in data["edges"]:
        if not EXT_REF_RE.match(e["from"]):
            parents[e["to"]].append(e)

    included: set[str] = {target_id}
    q = deque([target_id])
    while q:
        cur = q.popleft()
        for e in parents.get(cur, []):
            if e.get("type", "hard") == "hard" and e["from"] not in included:
                included.add(e["from"])
                q.append(e["from"])

    tgt = nstates[target_id]
    header_text = f"焦点前置路径：{tgt['code']} {tgt['title']}"
    lines = [
        "direction: down",
        "vars: {",
        "  d2-config: {",
        "    pad: 24",
        "  }",
        "}",
        f"header: {d2_quote(header_text)} {{",
        "  shape: text",
        "  style.font-size: 24",
        "  style.bold: true",
        '  style.font-color: "#0F172A"',
        "}",
        "",
    ]
    sorted_inc = sorted(included, key=lambda x: nstates[x]["code"])
    for nid in sorted_inc:
        lbl, style = node_style_block(nstates[nid], include_summary=True)
        lines.append(f"{d2_ident(nid)}: {d2_quote(lbl)} {{")
        lines.extend(f"  {sline}" for sline in style.splitlines())
        if nid == target_id:
            lines.append("  style.shadow: true")
        lines.append("}")
    if sorted_inc:
        lines.append(f"header -> {d2_ident(sorted_inc[0])}: {{style.opacity: 0}}")
    for e in data["edges"]:
        if e["from"] in included and e["to"] in included and e.get("type", "hard") == "hard":
            ml = int(e.get("min_level", 2))
            unmet = nstates[e["from"]]["effective_level"] < ml
            stroke = "#DC2626" if unmet else "#16A34A"
            lbl = f"需 L{ml}" if unmet else f"✓ L{ml}"
            lines.append(
                f"{d2_ident(e['from'])} -> {d2_ident(e['to'])}: {d2_quote(lbl)} {{\n"
                f'  style.stroke: "{stroke}"\n'
                "  style.stroke-width: 2\n"
                "  style.font-size: 14\n"
                "}"
            )
    lines.extend(["", legend_d2(), f"{d2_ident(target_id)} -> legend: {{style.opacity: 0}}"])
    return "\n".join(lines) + "\n"


def compile_d2(
    d2_bin: str,
    src: Path,
    png_out: Path,
    layout: str = "dagre",
    make_png: bool = True,
    png_scale: str = "2",
) -> None:
    svg_out = src.with_suffix(".svg")
    res = subprocess.run([d2_bin, "--layout", layout, "--dark-theme", "200", str(src), str(svg_out)], capture_output=True, text=True)
    if res.returncode != 0:
        raise RuntimeError(f"d2 SVG render failed for {src}:\n{res.stderr}")
    if make_png:
        png_out.parent.mkdir(parents=True, exist_ok=True)
        res_png = subprocess.run([d2_bin, "--layout", layout, "--scale", png_scale, str(src), str(png_out)], capture_output=True, text=True)
        if res_png.returncode != 0:
            raise RuntimeError(f"d2 PNG render failed for {src}:\n{res_png.stderr}")


# ---------------------------------------------------------------------------
# Obsidian Projection: Note Frontmatter/Nav, Topic Dashboard, Canvas
# ---------------------------------------------------------------------------


def _render_node_ref(nid: str, state: dict[str, Any], note_rel_map: dict[str, str | None], tdir: Path, suffix: str = "") -> str:
    st = state["nodes"][nid]
    label = f"{st['code']} · {st['title']}"
    nrel = note_rel_map.get(nid)
    ref = wikilink_for(tdir / nrel, alias=label) if nrel else label
    return f"{ref}（{status_badge(st)}{suffix}）"


def sync_note_file(
    note_file: Path,
    data: dict[str, Any],
    state: dict[str, Any],
    node: dict[str, Any],
    note_rel_map: dict[str, str | None],
    tdir: Path,
) -> None:
    raw = note_file.read_text(encoding="utf-8")
    fm, body = parse_frontmatter(raw)
    st = state["nodes"][node["id"]]

    tags = normalize_tags(fm.get("tags"))
    for req_tag in ("learnings", f"learnings/{data['topic']}"):
        if req_tag not in tags:
            tags.append(req_tag)

    managed = {
        "topic": data["topic"],
        "node_id": node["id"],
        "code": node["code"],
        "stage": node["stage"],
        "level": st["level"],
        "level_label": st["level_label"],
        "status": st["derived_state"],
        "review_due": st["review_due"],
        "stability_days": st["stability_days"],
        "last_reviewed_at": st["last_reviewed_at"],
        "next_review_at": st["next_review_at"],
        "review_count": st["review_count"],
        "tags": tags,
    }
    merged_fm: dict[str, Any] = {k: v for k, v in fm.items() if k not in managed}
    merged_fm.update(managed)

    prereqs: list[str] = []
    unlocks: list[str] = []
    for e in data.get("edges") or []:
        if EXT_REF_RE.match(e["from"]):
            if e["to"] == node["id"]:
                prereqs.append(f"`{e['from']}`（跨主题）")
            continue
        etype = e.get("type", "hard")
        ml = int(e.get("min_level", 2 if etype == "hard" else 1))
        if e["to"] == node["id"]:
            extra = " · 参考" if etype == "soft" else (f" · 需 L{ml}" if ml != 2 else "")
            prereqs.append(_render_node_ref(e["from"], state, note_rel_map, tdir, extra))
        if e["from"] == node["id"]:
            extra = " · 参考" if etype == "soft" else ""
            unlocks.append(_render_node_ref(e["to"], state, note_rel_map, tdir, extra))

    home_link = wikilink_for(VAULT_ROOT / DASHBOARD_GLOBAL_FILENAME, alias="🏠 知识库首页")
    dash_link = wikilink_for(tdir / DASHBOARD_TOPIC_FILENAME, alias="🗺️ 路线图总览")
    canvas_link = wikilink_for(tdir / CANVAS_TOPIC_FILENAME, alias="🎨 交互白板", strip_md=False)
    nav_block = "\n".join(
        [
            NAV_START,
            "---",
            "## 路线图导航",
            f"- **视图**：{home_link} · {dash_link} · {canvas_link}",
            f"- **前置依赖**：{'；'.join(prereqs) if prereqs else '无（起点节点）'}",
            f"- **后续解锁**：{'；'.join(unlocks) if unlocks else '无（终态节点）'}",
            NAV_END,
        ]
    )

    if NAV_START in body and NAV_END in body:
        pattern = re.compile(re.escape(NAV_START) + r".*?" + re.escape(NAV_END), re.DOTALL)
        new_body = pattern.sub(nav_block, body, count=1).rstrip() + "\n"
    else:
        new_body = body.rstrip() + "\n\n" + nav_block + "\n"

    new_content = format_frontmatter(merged_fm) + new_body
    if new_content != raw:
        note_file.write_text(new_content, encoding="utf-8")


def sync_topic_notes(data: dict[str, Any], state: dict[str, Any], tdir: Path) -> tuple[dict[str, str | None], int]:
    note_rel_map = {n["id"]: resolve_note_relpath(tdir, n) for n in data["nodes"]}
    synced = 0
    for n in data["nodes"]:
        nrel = note_rel_map[n["id"]]
        if nrel:
            sync_note_file(tdir / nrel, data, state, n, note_rel_map, tdir)
            synced += 1
    return note_rel_map, synced


def render_topic_dashboard(
    data: dict[str, Any],
    state: dict[str, Any],
    note_rel_map: dict[str, str | None],
    tdir: Path,
    has_png: bool,
    has_canvas: bool,
) -> str:
    m = state["metrics"]
    fm = {
        "topic": data["topic"],
        "title": state["title"],
        "target_level": m["target_level"],
        "target_met": m["target_met_nodes"],
        "total_nodes": m["total_active_nodes"],
        "ready_count": m["ready_count"],
        "review_due": m["review_due_total"],
        "remaining_hours": m["remaining_hours_to_target"],
        "as_of": m["as_of"],
        "tags": ["learnings", "learnings/dashboard", f"learnings/{data['topic']}"],
    }

    home_link = wikilink_for(VAULT_ROOT / DASHBOARD_GLOBAL_FILENAME, alias="🏠 返回知识库首页")
    lines = [
        f"# {state['title']} · 学习路线图",
        "",
        f"> [!info] 学习目标与当前进度（更新于 {m['as_of']}）",
        f"> - **全局入口**：{home_link}",
        f"> - **终态目标**：{state['goal']}",
        f"> - **达标进度**：`{progress_bar(m['target_met_nodes'], m['total_active_nodes'])}`（`{m['target_met_nodes']}/{m['total_active_nodes']}` 达到 L{m['target_level']}）",
        f"> - **状态分布**：可学 `{m['ready_count']}` · 待复习 `{m['review_due_total']}` · 未解锁 `{m['locked_count']}` · 剩余约 `{m['remaining_hours_to_target']:g}h` / 总计 `{m['total_est_hours']:g}h`",
    ]
    if has_canvas:
        canvas_link = wikilink_for(tdir / CANVAS_TOPIC_FILENAME, alias="🎨 打开交互式路线图 Canvas", strip_md=False)
        lines.append(f"> - **交互白板**：{canvas_link}（支持缩放与点击已学卡片直达笔记）")
    lines.append("")

    if state["today_reviews"]:
        lines.append(f"> [!warning] 本主题待复习（{len(state['today_reviews'])} 个）")
        for r in state["today_reviews"]:
            ref = _render_node_ref(r["id"], state, note_rel_map, tdir)
            ret_pct = f"{round((r['retention'] or 0.0) * 100)}%"
            lines.append(f"> - {ref} · 当前保持率约 `{ret_pct}` · 计划复习 `{r['next_review_at']}`")
        lines.append("")

    if state["recommended_next"]:
        lines.append("> [!tip] 推荐下一步主线")
        for nxt in state["recommended_next"]:
            cp = " 🔥关键路径" if nxt["on_critical_path"] else ""
            lines.append(
                f"> - **{nxt['code']} · {nxt['title']}**{cp}（约 `{nxt['est_hours']:g}h`，解锁下游 `{nxt['downstream_count']}` 个节点）"
            )
        lines.append("")

    if has_png:
        lines.extend(["## 全局总览", "", "![学习总览](assets/overview.png)", ""])

    lines.extend(["## 分阶段路线图与节点目录", ""])
    stage_stats_map = {s["id"]: s for s in state["stages"]}
    for st in data["stages"]:
        sid = st["id"]
        sinfo = stage_stats_map[sid]
        lines.append(f"### {st.get('code', '')} · {st['title']}（{sinfo['target_met']}/{sinfo['total']} 达标）")
        lines.append("")
        if has_png:
            is_active = sinfo["review_due"] > 0 or sinfo["ready"] > 0 or (0 < sinfo["started"] and sinfo["target_met"] < sinfo["total"])
            fold = "+" if is_active else "-"
            lines.append(f"> [!abstract]{fold} {st.get('code', '')} 阶段路线图")
            lines.append(f"> ![{st.get('code', '')} 路线图](assets/stages/{sid}.png)")
            lines.append("")

        lines.append("| 编号 | 知识点 | 掌握度 | 下次复习 | 耗时 |")
        lines.append("| :--- | :--- | :--- | :--- | :--- |")
        for n in data["nodes"]:
            if n["stage"] != sid:
                continue
            nst = state["nodes"][n["id"]]
            nrel = note_rel_map.get(n["id"])
            title_cell = wikilink_for(tdir / nrel, alias=n["title"], in_table=True) if nrel else n["title"]
            if nst["on_critical_path"] and nst["effective_level"] < m["target_level"]:
                title_cell += " 🔥"
            lines.append(
                f"| `{n['code']}` | {title_cell} | {status_badge(nst)} | {nst['next_review_at'] or '—'} | {nst['est_hours']:g}h |"
            )
        lines.append("")

    if has_png:
        lines.extend(["## 完整技能树", "", "> [!example]- 展开完整技能树大图（DAG）", "> ![完整技能树](assets/roadmap.png)", ""])

    lines.append(
        "> *本页由 `.ops/bin/vaultctl.py build` 自动生成，请勿手改；请直接编辑 `notes/` 下的节点笔记或与 Agent 对话推进进度。*"
    )
    return format_frontmatter(fm) + "\n".join(lines) + "\n"


def _canvas_color(st: dict[str, Any]) -> str | None:
    if st["review_due"]:
        return "1"
    return {
        "mastered": "4",
        "proficient": "5",
        "familiar": "3",
        "ready": "#2563EB",
        "waived": "6",
    }.get(st["derived_state"])


def _stage_group_color(sinfo: dict[str, Any]) -> str | None:
    if sinfo["total"] > 0 and sinfo["target_met"] == sinfo["total"]:
        return "4"
    if sinfo["review_due"] > 0:
        return "1"
    if sinfo["started"] > 0:
        return "5"
    if sinfo["ready"] > 0:
        return "#2563EB"
    return None


def render_obsidian_canvas(
    data: dict[str, Any],
    state: dict[str, Any],
    note_rel_map: dict[str, str | None],
    tdir: Path,
) -> dict[str, Any]:
    CARD_W, CARD_H = 320, 200
    GAP_X, GAP_Y = 64, 72
    MAX_PER_ROW = 3
    GROUP_PAD_X, GROUP_PAD_TOP, GROUP_PAD_BOTTOM, STAGE_GAP_Y = 48, 64, 44, 120

    canvas_nodes: list[dict[str, Any]] = []
    canvas_edges: list[dict[str, Any]] = []
    node_geom: dict[str, tuple[int, int, int, int]] = {}
    canvas_id_map: dict[str, str] = {}

    m = state["metrics"]
    home_link = wikilink_for(VAULT_ROOT / DASHBOARD_GLOBAL_FILENAME, alias="🏠 知识库首页")
    dash_link = wikilink_for(tdir / DASHBOARD_TOPIC_FILENAME, alias="🗺️ 路线图总览")
    header_w, header_h = 840, 150
    canvas_nodes.append(
        {
            "id": stable_hex_id(f"header:{data['topic']}"),
            "type": "text",
            "x": -header_w // 2,
            "y": 0,
            "width": header_w,
            "height": header_h,
            "text": (
                f"# {state['title']} · 技能树白板\n"
                f"**进度**：达标 `{m['target_met_nodes']}/{m['total_active_nodes']}`（目标 L{m['target_level']}）"
                f" · 可学 `{m['ready_count']}` · 待复习 `{m['review_due_total']}` · 剩余约 `{m['remaining_hours_to_target']:g}h`\n\n"
                f"{home_link} · {dash_link} · 🟢精通 🔵应用 🟡认知 🔷可学 🔴待复习 🟣豁免"
            ),
        }
    )

    stage_stats_map = {s["id"]: s for s in state["stages"]}
    cur_y = header_h + 90

    for st in data["stages"]:
        sid = st["id"]
        sinfo = stage_stats_map[sid]
        snodes = [n for n in data["nodes"] if n["stage"] == sid]
        snode_ids = {n["id"] for n in snodes}

        intra_parents: dict[str, list[str]] = defaultdict(list)
        intra_children: dict[str, list[str]] = defaultdict(list)
        for e in data["edges"]:
            if e["from"] in snode_ids and e["to"] in snode_ids:
                intra_parents[e["to"]].append(e["from"])
                intra_children[e["from"]].append(e["to"])

        depth: dict[str, int] = {}
        in_deg = {n["id"]: len(intra_parents[n["id"]]) for n in snodes}
        q = deque(sorted([nid for nid, d in in_deg.items() if d == 0], key=lambda x: state["nodes"][x]["code"]))
        while q:
            u = q.popleft()
            depth[u] = max((depth[p] + 1 for p in intra_parents[u] if p in depth), default=0)
            for v in intra_children[u]:
                in_deg[v] -= 1
                if in_deg[v] == 0:
                    q.append(v)
        for n in snodes:
            depth.setdefault(n["id"], 0)

        depth_buckets: dict[int, list[dict[str, Any]]] = defaultdict(list)
        for n in sorted(snodes, key=lambda x: x["code"]):
            depth_buckets[depth[n["id"]]].append(n)

        rows: list[list[dict[str, Any]]] = []
        for d in sorted(depth_buckets.keys()):
            bucket = depth_buckets[d]
            for i in range(0, len(bucket), MAX_PER_ROW):
                rows.append(bucket[i : i + MAX_PER_ROW])

        max_cols = max((len(r) for r in rows), default=1)
        inner_w = max_cols * CARD_W + max(0, max_cols - 1) * GAP_X
        inner_h = len(rows) * CARD_H + max(0, len(rows) - 1) * GAP_Y
        group_w = max(inner_w + 2 * GROUP_PAD_X, 520)
        group_h = inner_h + GROUP_PAD_TOP + GROUP_PAD_BOTTOM
        group_x, group_y = -group_w // 2, cur_y

        gnode: dict[str, Any] = {
            "id": stable_hex_id(f"group:{data['topic']}:{sid}"),
            "type": "group",
            "x": group_x,
            "y": group_y,
            "width": group_w,
            "height": group_h,
            "label": f"{st.get('code', '')} · {st['title']}（{sinfo['target_met']}/{sinfo['total']} 达标）",
        }
        gcol = _stage_group_color(sinfo)
        if gcol:
            gnode["color"] = gcol
        canvas_nodes.append(gnode)

        for r_idx, row in enumerate(rows):
            row_w = len(row) * CARD_W + max(0, len(row) - 1) * GAP_X
            row_start_x = -row_w // 2
            row_y = group_y + GROUP_PAD_TOP + r_idx * (CARD_H + GAP_Y)
            for c_idx, n in enumerate(row):
                nid = n["id"]
                nst = state["nodes"][nid]
                cid = stable_hex_id(f"node:{data['topic']}:{nid}")
                canvas_id_map[nid] = cid
                nx, ny = row_start_x + c_idx * (CARD_W + GAP_X), row_y
                node_geom[nid] = (nx, ny, CARD_W, CARD_H)

                nrel = note_rel_map.get(nid)
                col = _canvas_color(nst)
                if nrel:
                    cnode: dict[str, Any] = {
                        "id": cid,
                        "type": "file",
                        "file": vault_rel_posix(tdir / nrel),
                        "x": nx,
                        "y": ny,
                        "width": CARD_W,
                        "height": CARD_H,
                    }
                else:
                    cp = " 🔥" if nst["on_critical_path"] else ""
                    summary = nst["summary"] or ""
                    if len(summary) > 68:
                        summary = summary[:67] + "…"
                    cnode = {
                        "id": cid,
                        "type": "text",
                        "text": f"**{n['code']}** · {status_badge(nst)} · 约 {nst['est_hours']:g}h{cp}\n### {n['title']}\n{summary}",
                        "x": nx,
                        "y": ny,
                        "width": CARD_W,
                        "height": CARD_H,
                    }
                if col:
                    cnode["color"] = col
                canvas_nodes.append(cnode)

        cur_y = group_y + group_h + STAGE_GAP_Y

    for e in data.get("edges") or []:
        src, dst = e["from"], e["to"]
        if EXT_REF_RE.match(src) or src not in canvas_id_map or dst not in canvas_id_map:
            continue
        sx, sy, _, _ = node_geom[src]
        dx, dy, _, _ = node_geom[dst]
        if sy < dy:
            from_side, to_side = "bottom", "top"
        elif sy > dy:
            from_side, to_side = "top", "bottom"
        elif sx < dx:
            from_side, to_side = "right", "left"
        else:
            from_side, to_side = "left", "right"

        etype = e.get("type", "hard")
        ml = int(e.get("min_level", 2 if etype == "hard" else 1))
        cedge: dict[str, Any] = {
            "id": stable_hex_id(f"edge:{data['topic']}:{src}->{dst}"),
            "fromNode": canvas_id_map[src],
            "fromSide": from_side,
            "toNode": canvas_id_map[dst],
            "toSide": to_side,
        }
        if etype == "soft":
            cedge["label"] = "参考"
            cedge["color"] = "#94A3B8"
        else:
            if ml != 2:
                cedge["label"] = f"L{ml}"
            if ml == 3:
                cedge["color"] = "1"
        canvas_edges.append(cedge)

    return {"nodes": canvas_nodes, "edges": canvas_edges}


# ---------------------------------------------------------------------------
# Topic Operations (called by vaultctl & srs)
# ---------------------------------------------------------------------------


def init_topic(slug: str, title: str, goal: str, vault_dir: str, target_level: int = 2) -> Path:
    if not SLUG_RE.match(slug):
        raise ValueError(f"Invalid topic slug: {slug!r}")
    tdir = resolve_vault_path(vault_dir)
    if roadmap_file(tdir).exists():
        raise FileExistsError(f"Roadmap already exists at {roadmap_file(tdir)}")
    (tdir / ".roadmap" / "d2").mkdir(parents=True, exist_ok=True)
    (tdir / "notes").mkdir(parents=True, exist_ok=True)
    (tdir / "assets").mkdir(parents=True, exist_ok=True)

    srs_cfg = get_srs_cfg()
    scaffold = {
        "schema_version": 1,
        "topic": slug,
        "title": title,
        "goal": goal,
        "target_level": target_level,
        "review": {
            "target_retention": srs_cfg["target_retention"],
            "daily_review_cap": srs_cfg["daily_review_cap"],
            "min_stability": srs_cfg["min_stability"],
            "implicit_bonus_multiplier": srs_cfg["implicit_bonus_multiplier"],
            "initial_stability": srs_cfg["initial_stability"],
            "multipliers": srs_cfg["multipliers"],
        },
        "stages": [{"id": "s1-foundations", "code": "S1", "title": "基础概念"}],
        "goal_nodes": ["root-concept"],
        "nodes": [
            {
                "id": "root-concept",
                "code": "N01",
                "stage": "s1-foundations",
                "title": "核心概念起步",
                "est_hours": 1.5,
                "summary": "待补充。",
                "exit_criteria": {
                    1: "能用自己的话解释概念直觉。",
                    2: "能完成 1 个标准案例分析。",
                    3: "能指出边界条件与常见误区。",
                },
                "level": 0,
                "status_override": None,
                "override_reason": None,
                "waived_level": None,
                "evidence": None,
                "stability_days": None,
                "last_reviewed_at": None,
                "next_review_at": None,
                "review_count": 0,
            }
        ],
        "edges": [],
    }
    save_roadmap(tdir, scaffold)
    append_topic_event(tdir, {"type": "init", "topic": slug, "title": title, "path": vault_rel_posix(tdir)})

    cfg = load_config()
    cfg["roadmaps"][slug] = {"path": vault_rel_posix(tdir)}
    save_config(cfg)
    return tdir


def register_topic(slug: str, vault_dir: str) -> str:
    if not SLUG_RE.match(slug):
        raise ValueError(f"Invalid topic slug: {slug!r}")
    tdir = resolve_vault_path(vault_dir)
    if not roadmap_file(tdir).is_file():
        raise FileNotFoundError(f"No .roadmap/roadmap.yaml found under {tdir}")
    stored = vault_rel_posix(tdir)
    cfg = load_config()
    cfg["roadmaps"][slug] = {"path": stored}
    save_config(cfg)
    return stored


def build_topic(
    slug: str,
    as_of: dt.date,
    layout: str = "dagre",
    make_png: bool = True,
    make_canvas: bool = True,
) -> dict[str, Any]:
    data, tdir = load_roadmap(slug)
    errors, warnings = validate_roadmap(data)
    if errors:
        raise ValueError("Validation failed:\n" + "\n".join(errors))

    state = compute_state(data, as_of)
    d2_root = d2_root_dir(tdir)
    assets_root = assets_root_dir(tdir)
    (d2_root / "stages").mkdir(parents=True, exist_ok=True)
    (assets_root / "stages").mkdir(parents=True, exist_ok=True)

    spath = state_file(tdir)
    spath.write_text(json.dumps(state, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    targets: list[tuple[Path, Path, str]] = []
    ov = d2_root / "overview.d2"
    ov.write_text(render_overview_d2(data, state), encoding="utf-8")
    targets.append((ov, assets_root / "overview.png", "2"))

    full = d2_root / "roadmap.d2"
    full.write_text(render_full_d2(data, state), encoding="utf-8")
    targets.append((full, assets_root / "roadmap.png", "1"))

    for st in data["stages"]:
        sp = d2_root / "stages" / f"{st['id']}.d2"
        sp.write_text(render_stage_d2(data, state, st), encoding="utf-8")
        targets.append((sp, assets_root / "stages" / f"{st['id']}.png", "2"))

    built_files: list[str] = []
    if make_png:
        d2_bin = resolve_d2_bin()
        if not d2_bin:
            raise RuntimeError("d2 binary not found in PATH or ~/.local/bin/d2 (set D2_BIN).")
        for src, png_out, scale in targets:
            compile_d2(d2_bin, src, png_out=png_out, layout=layout, make_png=True, png_scale=scale)
            built_files.append(vault_rel_posix(png_out))
    else:
        for src, _, _ in targets:
            built_files.append(vault_rel_posix(src))

    note_rel_map, synced = sync_topic_notes(data, state, tdir)

    if make_canvas:
        canvas_data = render_obsidian_canvas(data, state, note_rel_map, tdir)
        (tdir / CANVAS_TOPIC_FILENAME).write_text(
            json.dumps(canvas_data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )

    dash_md = render_topic_dashboard(
        data,
        state,
        note_rel_map,
        tdir,
        has_png=make_png or (assets_root / "overview.png").is_file(),
        has_canvas=make_canvas or (tdir / CANVAS_TOPIC_FILENAME).is_file(),
    )
    (tdir / DASHBOARD_TOPIC_FILENAME).write_text(dash_md, encoding="utf-8")

    return {
        "slug": slug,
        "tdir": tdir,
        "warnings": warnings,
        "built_files": built_files,
        "synced_notes": synced,
        "state": state,
        "note_rel_map": note_rel_map,
    }


def apply_assess(
    slug: str,
    node_id: str,
    level: int,
    evidence: str,
    as_of: dt.date,
    note: str = "",
    force: bool = False,
) -> dict[str, Any]:
    data, tdir = load_roadmap(slug)
    cfg = get_srs_cfg(data.get("review"))
    node_map = {n["id"]: n for n in data["nodes"]}
    if node_id not in node_map:
        raise KeyError(f"Unknown node {node_id} in topic {slug}")
    node = node_map[node_id]

    unmet = []
    for e in data["edges"]:
        if e["to"] == node_id and e.get("type", "hard") == "hard" and not EXT_REF_RE.match(e["from"]):
            p = node_map[e["from"]]
            if not is_pruned(p):
                need = int(e.get("min_level", 2))
                if effective_level(p) < need:
                    unmet.append(f"{p['id']} (need L{need}, have L{effective_level(p)})")
    if unmet and not force:
        raise ValueError(f"Unmet hard prerequisites for {node_id}: {', '.join(unmet)} (use --force to override)")

    old_level = int(node.get("level", 0))
    node["level"] = level
    node["status_override"] = None
    node["override_reason"] = None
    node["evidence"] = evidence
    s0 = cfg["initial_stability"][level]
    prev_s = float(node["stability_days"]) if node.get("stability_days") else 0.0
    new_s = round(max(prev_s, s0), 2) if level >= old_level else round(s0, 2)
    node["stability_days"] = new_s
    node["last_reviewed_at"] = as_of.isoformat()
    dt_days = interval_from_stability(new_s, cfg["target_retention"])
    node["next_review_at"] = (as_of + dt.timedelta(days=dt_days)).isoformat()
    node["review_count"] = int(node.get("review_count", 0)) + 1

    ev = {
        "type": "assess",
        "node_id": node_id,
        "old_level": old_level,
        "new_level": level,
        "stability_days": new_s,
        "next_review_at": node["next_review_at"],
        "evidence": evidence,
        "note": note,
        "forced": bool(force and unmet),
    }
    append_topic_event(tdir, ev)
    append_srs_event({"source": f"roadmap:{slug}", "target": f"{slug}/{node_id}", **ev})

    implicit_bumped: list[str] = []
    if level >= 2:
        for e in data["edges"]:
            if e["to"] == node_id and e.get("type", "hard") == "hard" and not EXT_REF_RE.match(e["from"]):
                p = node_map[e["from"]]
                if p.get("status_override") in ("waived", "pruned"):
                    continue
                if int(p.get("level", 0)) >= 1 and p.get("stability_days"):
                    last_p = p.get("last_reviewed_at")
                    if last_p and (as_of - dt.date.fromisoformat(last_p)).days < 1:
                        continue
                    old_ps = float(p["stability_days"])
                    new_ps = round(old_ps * cfg["implicit_bonus_multiplier"], 2)
                    p["stability_days"] = new_ps
                    p["last_reviewed_at"] = as_of.isoformat()
                    p_dt = interval_from_stability(new_ps, cfg["target_retention"])
                    p["next_review_at"] = (as_of + dt.timedelta(days=p_dt)).isoformat()
                    implicit_bumped.append(p["id"])
                    imp_ev = {
                        "type": "implicit_review",
                        "node_id": p["id"],
                        "triggered_by": node_id,
                        "old_stability": old_ps,
                        "new_stability": new_ps,
                        "next_review_at": p["next_review_at"],
                    }
                    append_topic_event(tdir, imp_ev)
                    append_srs_event({"source": f"roadmap:{slug}", "target": f"{slug}/{p['id']}", **imp_ev})

    save_roadmap(tdir, data)
    return {
        "topic": slug,
        "node_id": node_id,
        "old_level": old_level,
        "new_level": level,
        "stability_days": new_s,
        "next_review_at": node["next_review_at"],
        "implicit_bumped": implicit_bumped,
    }


def apply_node_review(slug: str, node_id: str, quality: str, as_of: dt.date, note: str = "") -> dict[str, Any]:
    data, tdir = load_roadmap(slug)
    cfg = get_srs_cfg(data.get("review"))
    node_map = {n["id"]: n for n in data["nodes"]}
    if node_id not in node_map:
        raise KeyError(f"Unknown node {node_id} in topic {slug}")
    node = node_map[node_id]
    lvl = int(node.get("level", 0))
    if lvl < 1:
        raise ValueError(f"Node {slug}/{node_id} has not been assessed yet (level=0)")
    old_s = float(node.get("stability_days") or cfg["initial_stability"][lvl])
    new_s = next_stability(old_s, quality, cfg)
    dt_days = interval_from_stability(new_s, cfg["target_retention"])
    node["stability_days"] = new_s
    node["last_reviewed_at"] = as_of.isoformat()
    node["next_review_at"] = (as_of + dt.timedelta(days=dt_days)).isoformat()
    node["review_count"] = int(node.get("review_count", 0)) + 1

    ev = {
        "type": "review",
        "node_id": node_id,
        "quality": quality,
        "old_stability": old_s,
        "new_stability": new_s,
        "next_review_at": node["next_review_at"],
        "note": note,
    }
    append_topic_event(tdir, ev)
    append_srs_event({"source": f"roadmap:{slug}", "target": f"{slug}/{node_id}", **ev})
    save_roadmap(tdir, data)
    return {
        "target": f"{slug}/{node_id}",
        "title": f"{node['code']} · {node['title']}",
        "quality": quality,
        "old_stability": old_s,
        "new_stability": new_s,
        "next_review_at": node["next_review_at"],
        "interval_days": dt_days,
    }


def apply_override(
    slug: str,
    node_id: str,
    state_val: str,
    waived_level: int = 2,
    reason: str = "",
) -> dict[str, Any]:
    data, tdir = load_roadmap(slug)
    node_map = {n["id"]: n for n in data["nodes"]}
    if node_id not in node_map:
        raise KeyError(f"Unknown node {node_id} in topic {slug}")
    node = node_map[node_id]
    old = node.get("status_override")
    if state_val == "none":
        node["status_override"] = None
        node["override_reason"] = None
        node["waived_level"] = None
    else:
        node["status_override"] = state_val
        node["override_reason"] = reason
        node["waived_level"] = int(waived_level) if state_val == "waived" else None

    append_topic_event(
        tdir,
        {
            "type": "override",
            "node_id": node_id,
            "old_override": old,
            "new_override": node["status_override"],
            "waived_level": node.get("waived_level"),
            "reason": reason,
        },
    )
    save_roadmap(tdir, data)
    return {"topic": slug, "node_id": node_id, "old": old, "new": node["status_override"]}
