"""Global Ebbinghaus Spaced Repetition Service (SRS) for the Obsidian Vault."""

from __future__ import annotations

import datetime as dt
import json
import os
import uuid
from collections import defaultdict
from pathlib import Path
from typing import Any

import yaml

from common import (
    DASHBOARD_GLOBAL_FILENAME,
    DASHBOARD_TOPIC_FILENAME,
    SRS_EVENTS_PATH,
    SRS_ITEMS_PATH,
    VAULT_ROOT,
    extract_note_title,
    format_frontmatter,
    get_paths_cfg,
    get_srs_cfg,
    interval_from_stability,
    next_stability,
    normalize_tags,
    parse_frontmatter,
    resolve_vault_path,
    retention_for,
    vault_rel_posix,
)

EXCLUDED_ROOT_FILES = {DASHBOARD_GLOBAL_FILENAME, "README.md", "AGENTS.md"}


def load_srs_store() -> dict[str, Any]:
    if not SRS_ITEMS_PATH.is_file():
        return {"schema_version": 1, "items": {}}
    with SRS_ITEMS_PATH.open("r", encoding="utf-8") as fh:
        raw = yaml.safe_load(fh) or {}
    if not isinstance(raw, dict):
        raw = {}
    raw.setdefault("schema_version", 1)
    if not isinstance(raw.get("items"), dict):
        raw["items"] = {}
    return raw


def save_srs_store(store: dict[str, Any]) -> None:
    SRS_ITEMS_PATH.parent.mkdir(parents=True, exist_ok=True)
    with SRS_ITEMS_PATH.open("w", encoding="utf-8") as fh:
        fh.write("# 全局遗忘曲线（SRS）显式纳管（Opt-in）的独立笔记列表\n")
        fh.write("# 说明：学习路线图内的节点仍由各主题 .roadmap/roadmap.yaml 持有，并自动聚合进全局复习队列。\n")
        yaml.safe_dump(store, fh, allow_unicode=True, sort_keys=False, default_flow_style=False, width=100)


def append_srs_event(event: dict[str, Any]) -> None:
    SRS_EVENTS_PATH.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "timestamp": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
        **event,
    }
    with SRS_EVENTS_PATH.open("a", encoding="utf-8") as fh:
        fh.write(json.dumps(payload, ensure_ascii=False) + "\n")


def _normalize_note_rel(raw_path: str) -> tuple[Path, str]:
    target = resolve_vault_path(raw_path)
    try:
        rel = target.relative_to(VAULT_ROOT.resolve()).as_posix()
    except ValueError as exc:
        raise ValueError(f"Note must be inside vault ({VAULT_ROOT}): {target}") from exc
    return target, rel


def _generate_srs_id(existing_ids: set[str] | None = None) -> str:
    while True:
        candidate = f"srs_{uuid.uuid4().hex[:8]}"
        if not existing_ids or candidate not in existing_ids:
            return candidate


def _extract_srs_id(fm: dict[str, Any]) -> str | None:
    raw = fm.get("srs_id")
    if isinstance(raw, str) and raw.strip():
        return raw.strip()
    return None


def _all_store_srs_ids(items: dict[str, dict[str, Any]]) -> set[str]:
    return {
        str(item["srs_id"]).strip()
        for item in items.values()
        if isinstance(item.get("srs_id"), str) and item["srs_id"].strip()
    }


def _reconcile_moved_item_for_path(store: dict[str, Any], rel: str) -> bool:
    """If rel is not yet keyed in store['items'], migrate a missing item sharing its frontmatter srs_id."""
    items = store["items"]
    if rel in items:
        return False
    npath = VAULT_ROOT / rel
    if not npath.is_file():
        return False
    fm, body = parse_frontmatter(npath.read_text(encoding="utf-8"))
    note_srs_id = _extract_srs_id(fm)
    if not note_srs_id:
        return False
    for old_rel, old_item in list(items.items()):
        if old_item.get("srs_id") == note_srs_id and not (VAULT_ROOT / old_rel).is_file():
            migrated = items.pop(old_rel)
            migrated["title"] = extract_note_title(npath, fm, body)
            items[rel] = migrated
            append_srs_event(
                {
                    "type": "move",
                    "source": "note",
                    "srs_id": note_srs_id,
                    "from": old_rel,
                    "target": rel,
                    "via": "srs_id_reconcile",
                }
            )
            return True
    return False


def sync_standalone_note_frontmatter(rel_path: str, item: dict[str, Any], as_of: dt.date) -> bool:
    """Non-destructively update SRS frontmatter on a standalone vault note without touching body."""
    npath = VAULT_ROOT / rel_path
    if not npath.is_file():
        return False

    raw = npath.read_text(encoding="utf-8")
    fm, body = parse_frontmatter(raw)

    srs_id = item.get("srs_id")
    if not isinstance(srs_id, str) or not srs_id.strip():
        srs_id = _extract_srs_id(fm) or _generate_srs_id()
        item["srs_id"] = srs_id
    else:
        srs_id = srs_id.strip()

    paused = bool(item.get("paused", False))
    next_rev = item.get("next_review_at")
    due = bool(not paused and next_rev and dt.date.fromisoformat(next_rev) <= as_of)
    srs_status = "paused" if paused else ("due" if due else "active")

    tags = [t for t in normalize_tags(fm.get("tags")) if t != "srs/enroll"]
    if "srs" not in tags:
        tags.append("srs")

    managed: dict[str, Any] = {
        "srs": not paused,
        "srs_id": srs_id,
        "srs_status": srs_status,
        "srs_priority": int(item.get("priority", 2)),
        "stability_days": item.get("stability_days"),
        "last_reviewed_at": item.get("last_reviewed_at"),
        "next_review_at": item.get("next_review_at"),
        "review_count": int(item.get("review_count", 0)),
        "tags": tags,
    }

    merged_fm: dict[str, Any] = {}
    for k, v in fm.items():
        if k not in managed:
            merged_fm[k] = v
    merged_fm.update(managed)

    # Also keep item title fresh if note H1 / title changed
    item["title"] = extract_note_title(npath, fm, body)
    new_content = format_frontmatter(merged_fm) + body
    if new_content != raw:
        npath.write_text(new_content, encoding="utf-8")
    return True


def scan_vault_opt_in(
    roadmap_note_rels: set[str],
    roadmap_dirs: set[Path],
) -> dict[str, list[dict[str, Any]]]:
    """Read-only scan for moved SRS notes and standalone notes opted-in via frontmatter."""
    store = load_srs_store()
    items = store["items"]
    excluded_top_dirs = get_paths_cfg()["exclude_dirs"]

    missing_by_srs_id: dict[str, tuple[str, dict[str, Any]]] = {}
    for old_rel, item in items.items():
        sid = item.get("srs_id")
        if isinstance(sid, str) and sid.strip() and not (VAULT_ROOT / old_rel).is_file():
            missing_by_srs_id[sid.strip()] = (old_rel, item)

    moved_notes: list[dict[str, Any]] = []
    new_opt_in: list[dict[str, Any]] = []
    pause_requests: list[dict[str, Any]] = []
    resume_requests: list[dict[str, Any]] = []

    for dirpath, dirnames, filenames in os.walk(VAULT_ROOT):
        cur = Path(dirpath).resolve()
        # Skip hidden folders, assets, and configured excluded top-level dirs
        dirnames[:] = [
            d
            for d in dirnames
            if not d.startswith(".")
            and d != "assets"
            and not (cur == VAULT_ROOT.resolve() and d in excluded_top_dirs)
        ]

        for fname in filenames:
            if not fname.endswith(".md"):
                continue
            fpath = cur / fname
            rel = vault_rel_posix(fpath)
            if cur == VAULT_ROOT.resolve() and fname in EXCLUDED_ROOT_FILES:
                continue
            if fname == DASHBOARD_TOPIC_FILENAME:
                continue
            if rel in roadmap_note_rels:
                continue
            # Also skip notes inside a roadmap's notes/ folder that carry node_id
            in_roadmap_dir = any(cur == rd or rd in cur.parents for rd in roadmap_dirs)

            try:
                text = fpath.read_text(encoding="utf-8")
            except Exception:
                continue
            fm, body = parse_frontmatter(text)
            if in_roadmap_dir and fm.get("node_id"):
                continue

            tags = normalize_tags(fm.get("tags"))
            srs_flag = fm.get("srs")
            wants_enroll = srs_flag is True or "srs/enroll" in tags

            if rel not in items:
                note_srs_id = _extract_srs_id(fm)
                if note_srs_id and note_srs_id in missing_by_srs_id:
                    old_rel, old_item = missing_by_srs_id.pop(note_srs_id)
                    title = extract_note_title(fpath, fm, body)
                    moved_notes.append(
                        {
                            "old_path": old_rel,
                            "new_path": rel,
                            "srs_id": note_srs_id,
                            "title": title,
                        }
                    )
                    if not old_item.get("paused", False) and (
                        srs_flag is False or fm.get("srs_status") == "paused"
                    ):
                        pause_requests.append({"path": rel, "title": title})
                    elif old_item.get("paused", False) and srs_flag is True and fm.get("srs_status") != "paused":
                        resume_requests.append({"path": rel, "title": title})
                elif wants_enroll:
                    prompts = fm.get("srs_prompts") or []
                    if isinstance(prompts, str):
                        prompts = [prompts]
                    new_opt_in.append(
                        {
                            "path": rel,
                            "title": extract_note_title(fpath, fm, body),
                            "priority": int(fm.get("srs_priority", 2)),
                            "prompts": [str(p).strip() for p in prompts if str(p).strip()],
                        }
                    )
            else:
                item = items[rel]
                if not item.get("paused", False) and (srs_flag is False or fm.get("srs_status") == "paused"):
                    pause_requests.append({"path": rel, "title": item.get("title", fpath.stem)})
                elif item.get("paused", False) and srs_flag is True and fm.get("srs_status") != "paused":
                    resume_requests.append({"path": rel, "title": item.get("title", fpath.stem)})

    return {
        "moved_notes": moved_notes,
        "new_opt_in": new_opt_in,
        "pause_requests": pause_requests,
        "resume_requests": resume_requests,
    }


def apply_opt_in_reconcile(
    as_of: dt.date,
    roadmap_note_rels: set[str],
    roadmap_dirs: set[Path],
) -> dict[str, list[str]]:
    """Apply discovered move/opt-in/pause/resume changes into items.yaml."""
    scan = scan_vault_opt_in(roadmap_note_rels, roadmap_dirs)
    cfg = get_srs_cfg()
    store = load_srs_store()
    items = store["items"]
    used_ids = _all_store_srs_ids(items)
    moved: list[str] = []
    enrolled: list[str] = []
    paused: list[str] = []
    resumed: list[str] = []

    for mv in scan["moved_notes"]:
        old_rel = mv["old_path"]
        new_rel = mv["new_path"]
        if old_rel in items and new_rel not in items:
            migrated = items.pop(old_rel)
            migrated["title"] = mv["title"]
            items[new_rel] = migrated
            moved.append(f"{old_rel} -> {new_rel}")
            append_srs_event(
                {
                    "type": "move",
                    "source": "note",
                    "srs_id": mv["srs_id"],
                    "from": old_rel,
                    "target": new_rel,
                    "via": "srs_id_reconcile",
                }
            )

    for cand in scan["new_opt_in"]:
        rel = cand["path"]
        s0 = float(cfg["default_note_stability"])
        dt_days = interval_from_stability(s0, cfg["target_retention"])
        srs_id = _generate_srs_id(used_ids)
        used_ids.add(srs_id)
        items[rel] = {
            "srs_id": srs_id,
            "title": cand["title"],
            "priority": max(1, min(3, int(cand["priority"]))),
            "prompts": cand["prompts"],
            "stability_days": s0,
            "last_reviewed_at": as_of.isoformat(),
            "next_review_at": (as_of + dt.timedelta(days=dt_days)).isoformat(),
            "review_count": 0,
            "paused": False,
            "added_at": as_of.isoformat(),
        }
        enrolled.append(rel)
        append_srs_event(
            {
                "type": "enroll",
                "source": "note",
                "srs_id": srs_id,
                "target": rel,
                "via": "frontmatter_scan",
                "stability_days": s0,
                "next_review_at": items[rel]["next_review_at"],
            }
        )

    for req in scan["pause_requests"]:
        rel = req["path"]
        if rel in items:
            items[rel]["paused"] = True
            paused.append(rel)
            append_srs_event({"type": "pause", "source": "note", "target": rel, "via": "frontmatter_scan"})

    for req in scan["resume_requests"]:
        rel = req["path"]
        if rel in items:
            items[rel]["paused"] = False
            resumed.append(rel)
            append_srs_event({"type": "resume", "source": "note", "target": rel, "via": "frontmatter_scan"})

    if moved or enrolled or paused or resumed:
        save_srs_store(store)

    return {"moved": moved, "enrolled": enrolled, "paused": paused, "resumed": resumed}


def enroll_note(
    raw_path: str,
    as_of: dt.date,
    prompts: list[str] | None = None,
    priority: int = 2,
    stability: float | None = None,
    roadmap_note_rels: set[str] | None = None,
) -> dict[str, Any]:
    target, rel = _normalize_note_rel(raw_path)
    if not target.is_file():
        raise FileNotFoundError(f"Note not found: {target}")
    if target.suffix != ".md":
        raise ValueError(f"Only .md notes can be enrolled in SRS: {rel}")
    if roadmap_note_rels and rel in roadmap_note_rels:
        raise ValueError(f"Note {rel} is already managed by a Learning roadmap (automatically included in global SRS).")

    cfg = get_srs_cfg()
    store = load_srs_store()
    _reconcile_moved_item_for_path(store, rel)
    used_ids = _all_store_srs_ids(store["items"])
    raw = target.read_text(encoding="utf-8")
    fm, body = parse_frontmatter(raw)
    title = extract_note_title(target, fm, body)

    existing = store["items"].get(rel)
    if existing:
        if not isinstance(existing.get("srs_id"), str) or not existing["srs_id"].strip():
            existing["srs_id"] = _generate_srs_id(used_ids)
        if prompts:
            existing["prompts"] = prompts
        if priority is not None:
            existing["priority"] = max(1, min(3, int(priority)))
        if stability is not None:
            existing["stability_days"] = round(float(stability), 2)
            dt_days = interval_from_stability(existing["stability_days"], cfg["target_retention"])
            base = dt.date.fromisoformat(existing["last_reviewed_at"]) if existing.get("last_reviewed_at") else as_of
            existing["next_review_at"] = (base + dt.timedelta(days=dt_days)).isoformat()
        existing["paused"] = False
        existing["title"] = title
        item = existing
        ev_type = "update_enroll"
    else:
        s0 = round(float(stability if stability is not None else cfg["default_note_stability"]), 2)
        dt_days = interval_from_stability(s0, cfg["target_retention"])
        srs_id = _generate_srs_id(used_ids)
        item = {
            "srs_id": srs_id,
            "title": title,
            "priority": max(1, min(3, int(priority))),
            "prompts": prompts or [],
            "stability_days": s0,
            "last_reviewed_at": as_of.isoformat(),
            "next_review_at": (as_of + dt.timedelta(days=dt_days)).isoformat(),
            "review_count": 0,
            "paused": False,
            "added_at": as_of.isoformat(),
        }
        store["items"][rel] = item
        ev_type = "enroll"

    sync_standalone_note_frontmatter(rel, item, as_of)
    save_srs_store(store)
    append_srs_event(
        {
            "type": ev_type,
            "source": "note",
            "srs_id": item["srs_id"],
            "target": rel,
            "stability_days": item["stability_days"],
            "next_review_at": item["next_review_at"],
            "priority": item["priority"],
        }
    )
    return {"path": rel, **item}


def set_note_paused(raw_path: str, paused: bool, as_of: dt.date) -> dict[str, Any]:
    _, rel = _normalize_note_rel(raw_path)
    store = load_srs_store()
    _reconcile_moved_item_for_path(store, rel)
    if rel not in store["items"]:
        raise KeyError(f"Note not enrolled in SRS: {rel}")
    item = store["items"][rel]
    item["paused"] = paused
    sync_standalone_note_frontmatter(rel, item, as_of)
    save_srs_store(store)
    append_srs_event({"type": "pause" if paused else "resume", "source": "note", "target": rel})
    return {"path": rel, **item}


def remove_note(raw_path: str) -> str:
    _, rel = _normalize_note_rel(raw_path)
    store = load_srs_store()
    _reconcile_moved_item_for_path(store, rel)
    if rel not in store["items"]:
        raise KeyError(f"Note not enrolled in SRS: {rel}")
    del store["items"][rel]
    save_srs_store(store)
    append_srs_event({"type": "remove", "source": "note", "target": rel})
    # Also flip srs: false in frontmatter if file exists so next scan won't re-enroll
    npath = VAULT_ROOT / rel
    if npath.is_file():
        raw = npath.read_text(encoding="utf-8")
        fm, body = parse_frontmatter(raw)
        if fm:
            fm["srs"] = False
            fm["srs_status"] = "removed"
            fm.pop("srs_id", None)
            npath.write_text(format_frontmatter(fm) + body, encoding="utf-8")
    return rel


def review_standalone_note(rel: str, quality: str, as_of: dt.date, note: str = "") -> dict[str, Any]:
    cfg = get_srs_cfg()
    store = load_srs_store()
    _reconcile_moved_item_for_path(store, rel)
    if rel not in store["items"]:
        raise KeyError(f"Note not enrolled in SRS: {rel}")
    item = store["items"][rel]
    old_s = float(item.get("stability_days") or cfg["default_note_stability"])
    new_s = next_stability(old_s, quality, cfg)
    dt_days = interval_from_stability(new_s, cfg["target_retention"])
    item["stability_days"] = new_s
    item["last_reviewed_at"] = as_of.isoformat()
    item["next_review_at"] = (as_of + dt.timedelta(days=dt_days)).isoformat()
    item["review_count"] = int(item.get("review_count", 0)) + 1
    item["paused"] = False

    sync_standalone_note_frontmatter(rel, item, as_of)
    save_srs_store(store)
    append_srs_event(
        {
            "type": "review",
            "source": "note",
            "target": rel,
            "quality": quality,
            "old_stability": old_s,
            "new_stability": new_s,
            "next_review_at": item["next_review_at"],
            "note": note,
        }
    )
    return {
        "target": rel,
        "title": item["title"],
        "quality": quality,
        "old_stability": old_s,
        "new_stability": new_s,
        "next_review_at": item["next_review_at"],
        "interval_days": dt_days,
    }


def sync_all_standalone_notes(as_of: dt.date) -> tuple[int, list[str]]:
    store = load_srs_store()
    synced = 0
    missing: list[str] = []
    for rel, item in store["items"].items():
        if sync_standalone_note_frontmatter(rel, item, as_of):
            synced += 1
        else:
            missing.append(rel)
    if synced:
        save_srs_store(store)
    return synced, missing


def compute_global_srs_state(
    as_of: dt.date,
    roadmap_bundles: list[dict[str, Any]],
) -> dict[str, Any]:
    """Aggregate standalone opt-in notes + all roadmap learned nodes into one global Ebbinghaus queue."""
    cfg = get_srs_cfg()
    store = load_srs_store()
    today_str = as_of.isoformat()
    horizon_end = as_of + dt.timedelta(days=30)

    all_entries: list[dict[str, Any]] = []
    standalone_summary: list[dict[str, Any]] = []
    due_candidates: list[dict[str, Any]] = []
    missing_notes: list[str] = []
    forecast_map: dict[str, list[dict[str, Any]]] = defaultdict(list)

    # 1) Standalone opt-in notes
    for rel, item in sorted(store["items"].items()):
        exists = (VAULT_ROOT / rel).is_file()
        if not exists:
            missing_notes.append(rel)
        paused = bool(item.get("paused", False))
        next_rev = item.get("next_review_at")
        ret = retention_for(item.get("stability_days"), item.get("last_reviewed_at"), as_of)
        due = False
        overdue_days = 0
        if not paused and exists and next_rev:
            rev_d = dt.date.fromisoformat(next_rev)
            due = rev_d <= as_of
            overdue_days = max(0, (as_of - rev_d).days)
            if as_of <= rev_d <= horizon_end:
                forecast_map[next_rev].append({"source": "note", "target": rel, "title": item.get("title", rel)})
            elif rev_d < as_of:
                forecast_map[today_str].append(
                    {"source": "note", "target": rel, "title": f"{item.get('title', rel)} (逾期)"}
                )

        prio = int(item.get("priority", 2))
        entry = {
            "kind": "note",
            "id": rel,
            "target": rel,
            "note_rel": rel if exists else None,
            "source_label": "📝 知识卡片",
            "title": item.get("title", Path(rel).stem),
            "priority": prio,
            "prompts": item.get("prompts") or [],
            "paused": paused,
            "exists": exists,
            "review_due": due,
            "overdue_days": overdue_days,
            "retention": ret,
            "stability_days": item.get("stability_days"),
            "last_reviewed_at": item.get("last_reviewed_at"),
            "next_review_at": next_rev,
            "review_count": int(item.get("review_count", 0)),
            "impact_score": prio * 4,
        }
        standalone_summary.append(entry)
        if not paused and exists:
            all_entries.append(entry)
        if due:
            due_candidates.append(entry)

    # 2) Roadmap learned nodes
    for bundle in roadmap_bundles:
        slug = bundle["slug"]
        state = bundle["state"]
        tdir: Path = bundle["tdir"]
        note_rel_map: dict[str, str | None] = bundle["note_rel_map"]
        for nid, nst in state["nodes"].items():
            if nst["derived_state"] not in ("familiar", "proficient", "mastered"):
                continue
            next_rev = nst.get("next_review_at")
            if not next_rev:
                continue
            rev_d = dt.date.fromisoformat(next_rev)
            due = bool(nst["review_due"])
            overdue_days = max(0, (as_of - rev_d).days)
            if as_of <= rev_d <= horizon_end:
                forecast_map[next_rev].append(
                    {
                        "source": f"roadmap:{slug}",
                        "target": f"{slug}/{nid}",
                        "title": f"{nst['code']} {nst['title']}",
                    }
                )
            elif rev_d < as_of:
                forecast_map[today_str].append(
                    {
                        "source": f"roadmap:{slug}",
                        "target": f"{slug}/{nid}",
                        "title": f"{nst['code']} {nst['title']} (逾期)",
                    }
                )

            local_note = note_rel_map.get(nid)
            vault_note = vault_rel_posix(tdir / local_note) if local_note else None
            impact = (5 if nst["on_critical_path"] else 0) + min(10, int(nst["downstream_count"])) + (3 - int(nst["level"]))
            criteria = nst.get("exit_criteria") or {}
            lvl_prompt = criteria.get(nst["level"]) or criteria.get(str(nst["level"]))
            entry = {
                "kind": "roadmap",
                "id": f"{slug}/{nid}",
                "target": f"{slug}/{nid}",
                "topic": slug,
                "node_id": nid,
                "code": nst["code"],
                "level": nst["level"],
                "level_label": nst["level_label"],
                "note_rel": vault_note,
                "source_label": f"📘 {state['title']}",
                "title": f"{nst['code']} · {nst['title']}",
                "prompts": [str(lvl_prompt)] if lvl_prompt else [],
                "paused": False,
                "exists": True,
                "review_due": due,
                "overdue_days": overdue_days,
                "retention": nst["retention"],
                "stability_days": nst["stability_days"],
                "last_reviewed_at": nst["last_reviewed_at"],
                "next_review_at": next_rev,
                "review_count": nst["review_count"],
                "impact_score": impact,
            }
            all_entries.append(entry)
            if due:
                due_candidates.append(entry)

    # Unified global prioritization: lowest retention -> highest impact -> most overdue -> stable id
    due_candidates.sort(
        key=lambda x: (
            x["retention"] if x["retention"] is not None else 0.0,
            -x["impact_score"],
            -x["overdue_days"],
            x["id"],
        )
    )
    cap = cfg["daily_review_cap"]
    today_reviews = due_candidates[:cap]
    deferred_reviews = due_candidates[cap:]

    forecast_30d = [
        {"date": d, "count": len(items), "items": items}
        for d, items in sorted(forecast_map.items())
    ]

    return {
        "as_of": today_str,
        "daily_review_cap": cap,
        "total_active_items": len(all_entries),
        "standalone_total": len(standalone_summary),
        "standalone_active": sum(1 for x in standalone_summary if not x["paused"] and x["exists"]),
        "roadmap_tracked_total": sum(1 for x in all_entries if x["kind"] == "roadmap"),
        "review_due_total": len(due_candidates),
        "today_reviews": today_reviews,
        "deferred_reviews_count": len(deferred_reviews),
        "standalone_items": standalone_summary,
        "missing_notes": missing_notes,
        "forecast_30d": forecast_30d,
    }
