"""Shared utilities for the Obsidian Personal Knowledge OS (.ops/bin)."""

from __future__ import annotations

import datetime as dt
import hashlib
import math
import os
import re
import shutil
import sys
from pathlib import Path
from typing import Any

try:
    import yaml
except ImportError as exc:  # pragma: no cover
    print("ERROR: PyYAML is required (python3 -m pip install pyyaml).", file=sys.stderr)
    raise SystemExit(2) from exc

# /home/Zhou/vault/.ops/bin/common.py -> VAULT_ROOT = /home/Zhou/vault
BIN_DIR = Path(__file__).resolve().parent
OPS_DIR = BIN_DIR.parent
VAULT_ROOT = OPS_DIR.parent
CONFIG_PATH = OPS_DIR / "config.yaml"
SRS_DIR = OPS_DIR / "srs"
SRS_ITEMS_PATH = SRS_DIR / "items.yaml"
SRS_EVENTS_PATH = SRS_DIR / "events.jsonl"

DASHBOARD_GLOBAL_FILENAME = "00-Dashboard.md"
DASHBOARD_TOPIC_FILENAME = "00-路线图总览.md"
CANVAS_TOPIC_FILENAME = "roadmap.canvas"

SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9-]*$")
CODE_RE = re.compile(r"^[A-Z]\d{2,3}$")
EXT_REF_RE = re.compile(r"^ext:([a-z0-9][a-z0-9-]*)/([a-z0-9][a-z0-9-]*)$")
UNSAFE_FILENAME_RE = re.compile(r'[\\/:*?"<>|\n\r]+')

DEFAULT_PATHS_CFG: dict[str, Any] = {
    "inbox_dir": "00-Inbox",
    "exclude_dirs": ["99-Templates", "99-Attachments"],
}

DEFAULT_SRS_CFG: dict[str, Any] = {
    "daily_review_cap": 5,
    "target_retention": 0.85,
    "min_stability": 6.0,
    "default_note_stability": 12.0,
    "initial_stability": {1: 6.0, 2: 18.0, 3: 45.0},
    "multipliers": {"solid": 2.2, "shaky": 1.2, "forgotten": 0.4},
    "implicit_bonus_multiplier": 1.15,
}


def resolve_d2_bin() -> str | None:
    env_bin = os.environ.get("D2_BIN")
    if env_bin and Path(env_bin).is_file():
        return env_bin
    found = shutil.which("d2")
    if found:
        return found
    fallback = Path.home() / ".local" / "bin" / "d2"
    if fallback.is_file() and os.access(fallback, os.X_OK):
        return str(fallback)
    return None


def parse_date(value: str | None) -> dt.date:
    if not value:
        return dt.date.today()
    return dt.date.fromisoformat(value)


def load_config() -> dict[str, Any]:
    if not CONFIG_PATH.is_file():
        return {
            "schema_version": 1,
            "vault_name": "个人知识库",
            "srs": dict(DEFAULT_SRS_CFG),
            "roadmaps": {},
        }
    with CONFIG_PATH.open("r", encoding="utf-8") as fh:
        raw = yaml.safe_load(fh) or {}
    if not isinstance(raw, dict):
        raw = {}
    raw.setdefault("schema_version", 1)
    raw.setdefault("vault_name", "个人知识库")
    if not isinstance(raw.get("roadmaps"), dict):
        raw["roadmaps"] = {}
    if not isinstance(raw.get("srs"), dict):
        raw["srs"] = {}
    return raw


def save_config(cfg: dict[str, Any]) -> None:
    CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)
    with CONFIG_PATH.open("w", encoding="utf-8") as fh:
        fh.write("# 个人知识库服务总配置（由 .ops/bin/vaultctl.py 读取）\n")
        yaml.safe_dump(cfg, fh, allow_unicode=True, sort_keys=False, default_flow_style=False, width=100)


def get_paths_cfg() -> dict[str, Any]:
    raw = load_config().get("paths")
    if not isinstance(raw, dict):
        raw = {}
    inbox_raw = raw.get("inbox_dir", DEFAULT_PATHS_CFG["inbox_dir"])
    inbox_dir = str(inbox_raw).strip().strip("/") if inbox_raw else None
    excl_raw = raw.get("exclude_dirs", DEFAULT_PATHS_CFG["exclude_dirs"])
    if isinstance(excl_raw, str):
        excl_list = [excl_raw.strip().strip("/")] if excl_raw.strip() else []
    elif isinstance(excl_raw, list):
        excl_list = [str(x).strip().strip("/") for x in excl_raw if str(x).strip()]
    else:
        excl_list = []
    return {"inbox_dir": inbox_dir, "exclude_dirs": set(excl_list)}


def get_srs_cfg(override: dict[str, Any] | None = None) -> dict[str, Any]:
    global_raw = load_config().get("srs") or {}
    merged_raw = {**global_raw, **(override or {})}
    cfg = {
        "daily_review_cap": int(merged_raw.get("daily_review_cap", DEFAULT_SRS_CFG["daily_review_cap"])),
        "target_retention": float(merged_raw.get("target_retention", DEFAULT_SRS_CFG["target_retention"])),
        "min_stability": float(merged_raw.get("min_stability", DEFAULT_SRS_CFG["min_stability"])),
        "default_note_stability": float(
            merged_raw.get("default_note_stability", DEFAULT_SRS_CFG["default_note_stability"])
        ),
        "implicit_bonus_multiplier": float(
            merged_raw.get("implicit_bonus_multiplier", DEFAULT_SRS_CFG["implicit_bonus_multiplier"])
        ),
        "initial_stability": dict(DEFAULT_SRS_CFG["initial_stability"]),
        "multipliers": dict(DEFAULT_SRS_CFG["multipliers"]),
    }
    for src in (global_raw.get("initial_stability"), (override or {}).get("initial_stability")):
        for k, v in (src or {}).items():
            cfg["initial_stability"][int(k)] = float(v)
    for src in (global_raw.get("multipliers"), (override or {}).get("multipliers")):
        for k, v in (src or {}).items():
            cfg["multipliers"][str(k)] = float(v)
    return cfg


def interval_from_stability(stability: float, target_retention: float) -> int:
    return max(1, round(-stability * math.log(target_retention)))


def retention_for(stability_days: float | None, last_reviewed_at: str | None, as_of: dt.date) -> float | None:
    if not stability_days or not last_reviewed_at:
        return None
    days = max(0, (as_of - dt.date.fromisoformat(last_reviewed_at)).days)
    return round(math.exp(-days / float(stability_days)), 4)


def next_stability(old_s: float, quality: str, cfg: dict[str, Any]) -> float:
    mult = cfg["multipliers"][quality]
    if quality == "forgotten":
        return round(max(cfg["min_stability"], old_s * mult), 2)
    return round(old_s * mult, 2)


def vault_rel_posix(target: Path) -> str:
    try:
        return target.resolve().relative_to(VAULT_ROOT.resolve()).as_posix()
    except ValueError:
        return target.as_posix()


def resolve_vault_path(raw: str) -> Path:
    p = Path(raw).expanduser()
    return p.resolve() if p.is_absolute() else (VAULT_ROOT / p).resolve()


def wikilink_for(
    target: Path,
    alias: str | None = None,
    strip_md: bool = True,
    in_table: bool = False,
) -> str:
    rel = vault_rel_posix(target)
    if strip_md and rel.endswith(".md"):
        rel = rel[:-3]
    if alias:
        sep = r"\|" if in_table else "|"
        return f"[[{rel}{sep}{alias}]]"
    return f"[[{rel}]]"


def safe_filename(title: str) -> str:
    cleaned = UNSAFE_FILENAME_RE.sub("", title).strip()
    return re.sub(r"\s+", "-", cleaned)


def stable_hex_id(seed: str) -> str:
    return hashlib.sha1(seed.encode("utf-8")).hexdigest()[:16]


def progress_bar(done: int, total: int, width: int = 12) -> str:
    if total <= 0:
        return "░" * width + " 0%"
    ratio = max(0.0, min(1.0, done / total))
    filled = round(ratio * width)
    pct = round(ratio * 100)
    return "█" * filled + "░" * (width - filled) + f" {pct}%"


def parse_frontmatter(text: str) -> tuple[dict[str, Any], str]:
    if not text.startswith("---\n") and not text.startswith("---\r\n"):
        return {}, text
    lines = text.splitlines(keepends=True)
    end_idx = None
    for idx in range(1, len(lines)):
        if lines[idx].strip() == "---":
            end_idx = idx
            break
    if end_idx is None:
        return {}, text
    raw_fm = "".join(lines[1:end_idx])
    body = "".join(lines[end_idx + 1 :])
    try:
        parsed = yaml.safe_load(raw_fm)
    except Exception:
        return {}, text
    if not isinstance(parsed, dict):
        parsed = {}
    return parsed, body.lstrip("\r\n")


def format_frontmatter(fm: dict[str, Any]) -> str:
    dumped = yaml.safe_dump(fm, allow_unicode=True, sort_keys=False, default_flow_style=False, width=100).strip()
    return f"---\n{dumped}\n---\n\n"


def extract_note_title(note_path: Path, fm: dict[str, Any], body: str) -> str:
    if fm.get("title"):
        return str(fm["title"]).strip()
    for line in body.splitlines():
        stripped = line.strip()
        if stripped.startswith("# "):
            return stripped[2:].strip()
    return note_path.stem


def normalize_tags(raw: Any) -> list[str]:
    if not raw:
        return []
    if isinstance(raw, str):
        return [t.lstrip("#").strip() for t in re.split(r"[,\s]+", raw) if t.strip()]
    if isinstance(raw, list):
        return [str(t).lstrip("#").strip() for t in raw if str(t).strip()]
    return []
