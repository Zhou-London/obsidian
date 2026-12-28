#!/usr/bin/env python3
"""Unified CLI for the Obsidian Personal Knowledge OS (.ops/bin/vaultctl.py)."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

# Ensure sibling modules under .ops/bin/ are importable regardless of cwd
sys.path.insert(0, str(Path(__file__).resolve().parent))

from common import (
    VAULT_ROOT,
    get_paths_cfg,
    parse_date,
    resolve_d2_bin,
    vault_rel_posix,
)
from dashboard import list_inbox_notes, write_global_dashboard
from roadmap import (
    all_roadmap_dirs,
    all_roadmap_note_vault_rels,
    apply_assess,
    apply_node_review,
    apply_override,
    assets_root_dir,
    build_topic,
    compile_d2,
    compute_state,
    d2_root_dir,
    default_note_relpath,
    find_roadmap_node_by_ref,
    init_topic,
    load_all_roadmap_bundles,
    load_roadmap,
    register_topic,
    render_focus_d2,
    resolve_note_relpath,
    sync_note_file,
    validate_roadmap,
)
from srs import (
    apply_opt_in_reconcile,
    compute_global_srs_state,
    enroll_note,
    remove_note,
    review_standalone_note,
    scan_vault_opt_in,
    set_note_paused,
    sync_all_standalone_notes,
)


def _refresh_global_dashboard(as_of) -> Path:
    bundles = load_all_roadmap_bundles(as_of)
    srs_state = compute_global_srs_state(as_of, bundles)
    return write_global_dashboard(srs_state, bundles)


# ---------------------------------------------------------------------------
# Top-level commands: today, build
# ---------------------------------------------------------------------------


def cmd_today(args: argparse.Namespace) -> int:
    as_of = parse_date(args.date)
    bundles = load_all_roadmap_bundles(as_of)
    srs_state = compute_global_srs_state(as_of, bundles)
    roadmap_note_rels, roadmap_dirs = all_roadmap_note_vault_rels()
    pending_scan = scan_vault_opt_in(roadmap_note_rels, roadmap_dirs)
    inbox_files = [vault_rel_posix(p) for p in list_inbox_notes()]

    roadmaps_summary = []
    for b in bundles:
        st = b["state"]
        m = st["metrics"]
        roadmaps_summary.append(
            {
                "topic": b["slug"],
                "title": st["title"],
                "path": vault_rel_posix(b["tdir"]),
                "target_level": m["target_level"],
                "target_met": m["target_met_nodes"],
                "total_active": m["total_active_nodes"],
                "ready_count": m["ready_count"],
                "review_due": m["review_due_total"],
                "remaining_hours": m["remaining_hours_to_target"],
                "recommended_next": [
                    {
                        "id": x["id"],
                        "code": x["code"],
                        "title": x["title"],
                        "est_hours": x["est_hours"],
                        "on_critical_path": x["on_critical_path"],
                        "downstream_count": x["downstream_count"],
                    }
                    for x in st["recommended_next"]
                ],
            }
        )

    out = {
        "as_of": srs_state["as_of"],
        "global_srs": {
            "daily_review_cap": srs_state["daily_review_cap"],
            "total_active_items": srs_state["total_active_items"],
            "review_due_total": srs_state["review_due_total"],
            "deferred_reviews_count": srs_state["deferred_reviews_count"],
            "today_reviews": [
                {
                    "kind": x["kind"],
                    "target": x["target"],
                    "source": x["source_label"],
                    "title": x["title"],
                    "note_rel": x["note_rel"],
                    "retention": x["retention"],
                    "next_review_at": x["next_review_at"],
                    "prompts": x["prompts"],
                }
                for x in srs_state["today_reviews"]
            ],
            "missing_notes": srs_state["missing_notes"],
            "pending_opt_in_changes": pending_scan,
            "forecast_30d": srs_state["forecast_30d"],
        },
        "roadmaps": roadmaps_summary,
        "inbox": {
            "dir": get_paths_cfg()["inbox_dir"],
            "count": len(inbox_files),
            "files": inbox_files,
        },
    }
    print(json.dumps(out, ensure_ascii=False, indent=2))
    return 0


def cmd_build(args: argparse.Namespace) -> int:
    as_of = parse_date(args.date)
    roadmap_note_rels, roadmap_dirs = all_roadmap_note_vault_rels()

    # 1) Reconcile mobile/Obsidian frontmatter opt-in/pause/resume & sync standalone SRS notes
    reconciled = apply_opt_in_reconcile(as_of, roadmap_note_rels, roadmap_dirs)
    if reconciled["enrolled"]:
        print(f"Auto-enrolled SRS note(s) from frontmatter: {', '.join(reconciled['enrolled'])}")
    if reconciled["paused"]:
        print(f"Auto-paused SRS note(s) from frontmatter: {', '.join(reconciled['paused'])}")
    if reconciled["resumed"]:
        print(f"Auto-resumed SRS note(s) from frontmatter: {', '.join(reconciled['resumed'])}")

    synced_srs, missing_srs = sync_all_standalone_notes(as_of)
    print(f"Synced frontmatter on {synced_srs} standalone SRS note(s)")
    for miss in missing_srs:
        print(f"WARN: enrolled SRS note missing: {miss}", file=sys.stderr)

    # 2) Build target roadmap(s)
    slugs = [args.topic] if args.topic else sorted(all_roadmap_dirs().keys())
    for slug in slugs:
        res = build_topic(
            slug,
            as_of=as_of,
            layout=args.layout,
            make_png=not args.no_png,
            make_canvas=not args.no_canvas,
        )
        for w in res["warnings"]:
            print(f"WARN ({slug}): {w}")
        print(
            f"Built roadmap {slug}: {len(res['built_files'])} diagram(s), "
            f"{res['synced_notes']} synced note(s), dashboard + {'canvas' if not args.no_canvas else 'no-canvas'}"
        )

    # 3) Regenerate vault-wide 00-Dashboard.md
    dash_path = _refresh_global_dashboard(as_of)
    print(f"Built global dashboard: {vault_rel_posix(dash_path)}")
    return 0


# ---------------------------------------------------------------------------
# SRS subcommands
# ---------------------------------------------------------------------------


def cmd_srs_list(args: argparse.Namespace) -> int:
    as_of = parse_date(args.date)
    bundles = load_all_roadmap_bundles(as_of)
    srs_state = compute_global_srs_state(as_of, bundles)
    out = {
        "as_of": srs_state["as_of"],
        "daily_review_cap": srs_state["daily_review_cap"],
        "total_active_items": srs_state["total_active_items"],
        "review_due_total": srs_state["review_due_total"],
        "standalone_items": srs_state["standalone_items"],
        "today_reviews": [
            {
                "kind": x["kind"],
                "target": x["target"],
                "title": x["title"],
                "retention": x["retention"],
                "next_review_at": x["next_review_at"],
            }
            for x in srs_state["today_reviews"]
        ],
    }
    print(json.dumps(out, ensure_ascii=False, indent=2))
    return 0


def cmd_srs_scan(args: argparse.Namespace) -> int:
    as_of = parse_date(args.date)
    roadmap_note_rels, roadmap_dirs = all_roadmap_note_vault_rels()
    if args.apply:
        res = apply_opt_in_reconcile(as_of, roadmap_note_rels, roadmap_dirs)
        print(json.dumps(res, ensure_ascii=False, indent=2))
    else:
        res = scan_vault_opt_in(roadmap_note_rels, roadmap_dirs)
        print(json.dumps(res, ensure_ascii=False, indent=2))
    return 0


def cmd_srs_add(args: argparse.Namespace) -> int:
    as_of = parse_date(args.date)
    roadmap_note_rels, _ = all_roadmap_note_vault_rels()
    item = enroll_note(
        args.note,
        as_of=as_of,
        prompts=args.prompt,
        priority=args.priority,
        stability=args.stability,
        roadmap_note_rels=roadmap_note_rels,
    )
    print(
        f"Enrolled SRS note {item['path']} ({item['title']}): "
        f"S={item['stability_days']}d, next_review_at={item['next_review_at']}, priority={item['priority']}"
    )
    return 0


def cmd_srs_review(args: argparse.Namespace) -> int:
    as_of = parse_date(args.date)
    # 1) Check if target matches a roadmap node (`<slug>/<node-id>` or roadmap note path)
    rm_match = find_roadmap_node_by_ref(args.target)
    if rm_match:
        slug, nid = rm_match
        res = apply_node_review(slug, nid, args.quality, as_of, note=args.note or "")
        print(
            f"Reviewed roadmap node {res['target']} ({res['quality']}): "
            f"S {res['old_stability']}d -> {res['new_stability']}d, "
            f"next_review_at={res['next_review_at']} (in {res['interval_days']}d)"
        )
        return 0

    # 2) Otherwise treat as standalone SRS note path
    rel = vault_rel_posix((VAULT_ROOT / args.target).resolve()) if not Path(args.target).is_absolute() else vault_rel_posix(Path(args.target))
    res = review_standalone_note(rel, args.quality, as_of, note=args.note or "")
    print(
        f"Reviewed SRS note {res['target']} ({res['quality']}): "
        f"S {res['old_stability']}d -> {res['new_stability']}d, "
        f"next_review_at={res['next_review_at']} (in {res['interval_days']}d)"
    )
    return 0


def cmd_srs_pause(args: argparse.Namespace) -> int:
    item = set_note_paused(args.note, paused=True, as_of=parse_date(args.date))
    print(f"Paused SRS note: {item['path']}")
    return 0


def cmd_srs_resume(args: argparse.Namespace) -> int:
    item = set_note_paused(args.note, paused=False, as_of=parse_date(args.date))
    print(f"Resumed SRS note: {item['path']} (next_review_at={item['next_review_at']})")
    return 0


def cmd_srs_remove(args: argparse.Namespace) -> int:
    rel = remove_note(args.note)
    print(f"Removed SRS note from tracking: {rel}")
    return 0


# ---------------------------------------------------------------------------
# Learn (Roadmap) subcommands
# ---------------------------------------------------------------------------


def cmd_learn_list(args: argparse.Namespace) -> int:
    as_of = parse_date(args.date)
    bundles = load_all_roadmap_bundles(as_of)
    rows = []
    for b in bundles:
        st = b["state"]
        m = st["metrics"]
        rows.append(
            {
                "topic": b["slug"],
                "title": st["title"],
                "path": vault_rel_posix(b["tdir"]),
                "progress": f"{m['target_met_nodes']}/{m['total_active_nodes']} (L{m['target_level']})",
                "ready": m["ready_count"],
                "review_due": m["review_due_total"],
            }
        )
    print(json.dumps(rows, ensure_ascii=False, indent=2))
    return 0


def cmd_learn_init(args: argparse.Namespace) -> int:
    tdir = init_topic(args.topic, args.title, args.goal, args.vault_dir, target_level=args.target_level)
    print(f"Initialized learning topic {args.topic} at {vault_rel_posix(tdir)}")
    return 0


def cmd_learn_register(args: argparse.Namespace) -> int:
    stored = register_topic(args.topic, args.vault_dir)
    print(f"Registered {args.topic} -> {stored}")
    return 0


def cmd_learn_note(args: argparse.Namespace) -> int:
    data, tdir = load_roadmap(args.topic)
    node_map = {n["id"]: n for n in data["nodes"]}
    if args.node_id not in node_map:
        print(f"ERROR: unknown node {args.node_id}", file=sys.stderr)
        return 1
    node = node_map[args.node_id]
    rel = resolve_note_relpath(tdir, node) or default_note_relpath(node)
    npath = tdir / rel
    if args.create and not npath.exists():
        npath.parent.mkdir(parents=True, exist_ok=True)
        npath.write_text(
            f"# {node['code']} · {node['title']}\n\n"
            f"- **核心摘要**：{node.get('summary', '')}\n\n"
            "## 核心概念卡片\n\n"
            "- \n\n"
            "## 验收记录\n\n"
            "- 待验收。\n",
            encoding="utf-8",
        )
        state = compute_state(data, parse_date(args.date))
        note_rel_map = {n["id"]: resolve_note_relpath(tdir, n) for n in data["nodes"]}
        sync_note_file(npath, data, state, node, note_rel_map, tdir)
    print(str(npath))
    return 0


def cmd_learn_validate(args: argparse.Namespace) -> int:
    data, tdir = load_roadmap(args.topic)
    errors, warnings = validate_roadmap(data)
    for w in warnings:
        print(f"WARN: {w}")
    for e in errors:
        print(f"ERROR: {e}", file=sys.stderr)
    if errors:
        print(f"FAILED: {len(errors)} error(s), {len(warnings)} warning(s)", file=sys.stderr)
        return 1
    print(
        f"OK ({vault_rel_posix(tdir)}): {len(data.get('nodes', []))} nodes, "
        f"{len(data.get('edges', []))} edges, {len(warnings)} warning(s)"
    )
    return 0


def cmd_learn_next(args: argparse.Namespace) -> int:
    data, tdir = load_roadmap(args.topic)
    errors, _ = validate_roadmap(data)
    if errors:
        for e in errors:
            print(f"ERROR: {e}", file=sys.stderr)
        return 1
    state = compute_state(data, parse_date(args.date))
    out = {
        "topic": state["topic"],
        "title": state["title"],
        "path": vault_rel_posix(tdir),
        "goal": state["goal"],
        "metrics": state["metrics"],
        "critical_path": state["critical_path"],
        "today_reviews": [
            {
                "id": x["id"],
                "code": x["code"],
                "title": x["title"],
                "level": x["level"],
                "retention": x["retention"],
                "next_review_at": x["next_review_at"],
            }
            for x in state["today_reviews"]
        ],
        "deferred_reviews_count": state["deferred_reviews_count"],
        "recommended_next": [
            {
                "id": x["id"],
                "code": x["code"],
                "title": x["title"],
                "stage": x["stage"],
                "est_hours": x["est_hours"],
                "on_critical_path": x["on_critical_path"],
                "downstream_count": x["downstream_count"],
                "exit_criteria": x["exit_criteria"],
            }
            for x in state["recommended_next"]
        ],
        "upgrade_candidates": [
            {
                "id": x["id"],
                "code": x["code"],
                "title": x["title"],
                "level": x["level"],
                "next_level_criteria": x["exit_criteria"].get(x["level"] + 1)
                or x["exit_criteria"].get(str(x["level"] + 1)),
            }
            for x in state["upgrade_candidates"]
        ],
        "forecast_30d": state["forecast_30d"],
    }
    print(json.dumps(out, ensure_ascii=False, indent=2))
    return 0


def cmd_learn_assess(args: argparse.Namespace) -> int:
    res = apply_assess(
        args.topic,
        args.node_id,
        level=args.level,
        evidence=args.evidence,
        as_of=parse_date(args.date),
        note=args.note or "",
        force=args.force,
    )
    print(
        f"Assessed {res['topic']}/{res['node_id']}: L{res['old_level']} -> L{res['new_level']}, "
        f"S={res['stability_days']}d, next_review_at={res['next_review_at']}"
        + (f", implicit_review={res['implicit_bumped']}" if res["implicit_bumped"] else "")
    )
    return 0


def cmd_learn_review(args: argparse.Namespace) -> int:
    res = apply_node_review(args.topic, args.node_id, args.quality, parse_date(args.date), note=args.note or "")
    print(
        f"Reviewed {res['target']} ({res['quality']}): S {res['old_stability']}d -> {res['new_stability']}d, "
        f"next_review_at={res['next_review_at']} (in {res['interval_days']}d)"
    )
    return 0


def cmd_learn_override(args: argparse.Namespace) -> int:
    res = apply_override(args.topic, args.node_id, args.state, waived_level=args.waived_level, reason=args.reason or "")
    print(f"Updated override for {res['topic']}/{res['node_id']}: {res['old']} -> {res['new']}")
    return 0


def cmd_learn_build(args: argparse.Namespace) -> int:
    as_of = parse_date(args.date)
    res = build_topic(
        args.topic,
        as_of=as_of,
        layout=args.layout,
        make_png=not args.no_png,
        make_canvas=not args.no_canvas,
    )
    for w in res["warnings"]:
        print(f"WARN: {w}")
    for f in res["built_files"]:
        print(f"Built {f}")
    print(f"Synced frontmatter & nav on {res['synced_notes']} note(s)")
    dash = _refresh_global_dashboard(as_of)
    print(f"Refreshed global dashboard: {vault_rel_posix(dash)}")
    return 0


def cmd_learn_focus(args: argparse.Namespace) -> int:
    data, tdir = load_roadmap(args.topic)
    if not any(n["id"] == args.node_id for n in data["nodes"]):
        print(f"ERROR: unknown node {args.node_id}", file=sys.stderr)
        return 1
    d2_bin = resolve_d2_bin()
    if not d2_bin:
        print("ERROR: d2 binary not found.", file=sys.stderr)
        return 2
    state = compute_state(data, parse_date(args.date))
    fdir = d2_root_dir(tdir) / "focus"
    fdir.mkdir(parents=True, exist_ok=True)
    fp = fdir / f"{args.node_id}.d2"
    fp.write_text(render_focus_d2(data, state, args.node_id), encoding="utf-8")
    png_out = assets_root_dir(tdir) / "focus" / f"{args.node_id}.png"
    compile_d2(d2_bin, fp, png_out=png_out, layout=args.layout, make_png=not args.no_png)
    print(f"Built {vault_rel_posix(png_out if not args.no_png else fp)}")
    return 0


# ---------------------------------------------------------------------------
# Argument Parser
# ---------------------------------------------------------------------------


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description="Obsidian Personal Knowledge OS CLI (SRS + Learning Roadmaps)")
    sub = p.add_subparsers(dest="cmd", required=True)

    pt = sub.add_parser("today", help="Show unified daily briefing (global SRS reviews + roadmaps + Inbox)")
    pt.add_argument("--date", help="Override reference date YYYY-MM-DD")
    pt.set_defaults(func=cmd_today)

    pb = sub.add_parser("build", help="Sync global SRS notes, build roadmaps (D2/Canvas/Dashboard), and update 00-Dashboard.md")
    pb.add_argument("--topic", help="Build only a specific roadmap slug (still refreshes global 00-Dashboard.md)")
    pb.add_argument("--date", help="Override reference date YYYY-MM-DD")
    pb.add_argument("--layout", choices=("dagre", "elk", "tala"), default="dagre")
    pb.add_argument("--no-png", action="store_true")
    pb.add_argument("--no-canvas", action="store_true")
    pb.set_defaults(func=cmd_build)

    # --- srs ---
    psrs = sub.add_parser("srs", help="Global Ebbinghaus spaced-repetition service")
    srs_sub = psrs.add_subparsers(dest="srs_cmd", required=True)

    psl = srs_sub.add_parser("list", help="List global SRS status and standalone enrolled notes")
    psl.add_argument("--date")
    psl.set_defaults(func=cmd_srs_list)

    psc = srs_sub.add_parser("scan", help="Scan vault for notes opted-in via frontmatter `srs: true`")
    psc.add_argument("--apply", action="store_true", help="Apply discovered enroll/pause/resume changes")
    psc.add_argument("--date")
    psc.set_defaults(func=cmd_srs_scan)

    psa = srs_sub.add_parser("add", help="Explicitly enroll a vault note into global SRS (opt-in)")
    psa.add_argument("note", help="Path to note (relative to vault root or absolute)")
    psa.add_argument("--prompt", action="append", help="Active-recall prompt/question (repeatable)")
    psa.add_argument("--priority", type=int, choices=(1, 2, 3), default=2)
    psa.add_argument("--stability", type=float, help="Override initial stability in days")
    psa.add_argument("--date")
    psa.set_defaults(func=cmd_srs_add)

    psr = srs_sub.add_parser("review", help="Record review quality for a standalone note OR roadmap node")
    psr.add_argument("target", help="Vault-relative note path OR `<topic-slug>/<node-id>`")
    psr.add_argument("--quality", choices=("solid", "shaky", "forgotten"), required=True)
    psr.add_argument("--note")
    psr.add_argument("--date")
    psr.set_defaults(func=cmd_srs_review)

    psp = srs_sub.add_parser("pause", help="Pause a standalone SRS note without losing history")
    psp.add_argument("note")
    psp.add_argument("--date")
    psp.set_defaults(func=cmd_srs_pause)

    psres = srs_sub.add_parser("resume", help="Resume a paused standalone SRS note")
    psres.add_argument("note")
    psres.add_argument("--date")
    psres.set_defaults(func=cmd_srs_resume)

    psrm = srs_sub.add_parser("remove", help="Remove a standalone note from SRS tracking")
    psrm.add_argument("note")
    psrm.set_defaults(func=cmd_srs_remove)

    # --- learn ---
    plearn = sub.add_parser("learn", help="DAG learning roadmap service")
    lsub = plearn.add_subparsers(dest="learn_cmd", required=True)

    pll = lsub.add_parser("list", help="List all learning roadmaps")
    pll.add_argument("--date")
    pll.set_defaults(func=cmd_learn_list)

    pli = lsub.add_parser("init", help="Initialize a new learning topic in the vault (new or existing dir)")
    pli.add_argument("topic")
    pli.add_argument("--title", required=True)
    pli.add_argument("--goal", required=True)
    pli.add_argument("--vault-dir", required=True, help="Relative path inside vault, e.g. '专题/Rust核心'")
    pli.add_argument("--target-level", type=int, choices=(1, 2, 3), default=2)
    pli.set_defaults(func=cmd_learn_init)

    plreg = lsub.add_parser("register", help="Register an existing roadmap directory in .ops/config.yaml")
    plreg.add_argument("topic")
    plreg.add_argument("vault_dir")
    plreg.set_defaults(func=cmd_learn_register)

    pln = lsub.add_parser("note", help="Resolve (or scaffold) a node's Obsidian note path")
    pln.add_argument("topic")
    pln.add_argument("node_id")
    pln.add_argument("--create", action="store_true")
    pln.add_argument("--date")
    pln.set_defaults(func=cmd_learn_note)

    plv = lsub.add_parser("validate", help="Validate DAG schema and invariants")
    plv.add_argument("topic")
    plv.set_defaults(func=cmd_learn_validate)

    plnx = lsub.add_parser("next", help="Show scheduling JSON for a learning topic")
    plnx.add_argument("topic")
    plnx.add_argument("--date")
    plnx.set_defaults(func=cmd_learn_next)

    pla = lsub.add_parser("assess", help="Record verified mastery level assessment (L1/L2/L3)")
    pla.add_argument("topic")
    pla.add_argument("node_id")
    pla.add_argument("--level", type=int, choices=(1, 2, 3), required=True)
    pla.add_argument("--evidence", required=True)
    pla.add_argument("--note")
    pla.add_argument("--date")
    pla.add_argument("--force", action="store_true")
    pla.set_defaults(func=cmd_learn_assess)

    plr = lsub.add_parser("review", help="Record spaced-repetition review for a roadmap node")
    plr.add_argument("topic")
    plr.add_argument("node_id")
    plr.add_argument("--quality", choices=("solid", "shaky", "forgotten"), required=True)
    plr.add_argument("--note")
    plr.add_argument("--date")
    plr.set_defaults(func=cmd_learn_review)

    plo = lsub.add_parser("override", help="Set waived / pruned / none override on a node")
    plo.add_argument("topic")
    plo.add_argument("node_id")
    plo.add_argument("--state", choices=("waived", "pruned", "none"), required=True)
    plo.add_argument("--waived-level", type=int, choices=(1, 2, 3), default=2)
    plo.add_argument("--reason")
    plo.set_defaults(func=cmd_learn_override)

    plb = lsub.add_parser("build", help="Build one roadmap (D2 PNG + Canvas + Dashboard) and refresh 00-Dashboard.md")
    plb.add_argument("topic")
    plb.add_argument("--date")
    plb.add_argument("--layout", choices=("dagre", "elk", "tala"), default="dagre")
    plb.add_argument("--no-png", action="store_true")
    plb.add_argument("--no-canvas", action="store_true")
    plb.set_defaults(func=cmd_learn_build)

    plf = lsub.add_parser("focus", help="Render upstream prerequisite DAG for one node")
    plf.add_argument("topic")
    plf.add_argument("node_id")
    plf.add_argument("--date")
    plf.add_argument("--layout", choices=("dagre", "elk", "tala"), default="dagre")
    plf.add_argument("--no-png", action="store_true")
    plf.set_defaults(func=cmd_learn_focus)

    return p


def main() -> int:
    parser = build_parser()
    args = parser.parse_args()
    try:
        return int(args.func(args))
    except (FileNotFoundError, ValueError, KeyError, RuntimeError) as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
