#!/usr/bin/env python3
"""Compile Alderich JSON lore into bounded, static C records.

The game has no runtime JSON parser and no gameplay heap.  This tool is run at
build time; its output contains only fixed-size structs and const arrays.

Supported input layouts:
  * one object containing any of towns, monsters, heroes, artifacts, factions
  * canonical per-category files (for example {"towns": [...]})
  * canonical heroes.json, whose hero list is named "classes"
  * a bare list, with the category inferred from the filename
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import unicodedata
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Set


ROOT = Path(__file__).resolve().parent.parent
CATEGORIES = ("towns", "monsters", "heroes", "artifacts", "factions")
MAX_RECORDS = {
    "towns": 64,
    "monsters": 64,
    "heroes": 32,
    "artifacts": 64,
    "factions": 64,
}

# Every string is truncated to its destination array, including the terminator.
NAME_SIZE = 48
ID_SIZE = 32
TEXT_SIZE = 96
REGION_SIZE = 32
KIND_SIZE = 32
SMALL_SIZE = 24


def ascii_text(value: Any, limit: int) -> str:
    """Return deterministic, font-friendly text that fits a C array."""
    if value is None:
        return ""
    if not isinstance(value, str):
        value = str(value)
    value = unicodedata.normalize("NFKD", value)
    value = value.encode("ascii", "ignore").decode("ascii")
    value = value.replace("\x00", "")
    return value[: max(0, limit - 1)]


def c_string(value: str) -> str:
    """Quote one ASCII string using C, rather than JSON, escaping rules."""
    out = ['"']
    for char in value:
        code = ord(char)
        if char == "\\":
            out.append("\\\\")
        elif char == '"':
            out.append('\\"')
        elif char == "\n":
            out.append("\\n")
        elif char == "\r":
            out.append("\\r")
        elif char == "\t":
            out.append("\\t")
        elif 32 <= code <= 126:
            out.append(char)
        else:
            out.append("?")
    out.append('"')
    return "".join(out)


def slug(value: Any) -> str:
    text = ascii_text(value, 256).lower()
    text = re.sub(r"[^a-z0-9]+", "-", text).strip("-")
    return text[: ID_SIZE - 1]


def integer(value: Any, default: int = 0, low: int = -32768, high: int = 32767) -> int:
    if isinstance(value, bool):
        value = int(value)
    try:
        number = int(value)
    except (TypeError, ValueError, OverflowError):
        number = default
    return max(low, min(high, number))


def category_from_filename(path: Path) -> Optional[str]:
    stem = path.stem.lower().replace("_", "-")
    for category in CATEGORIES:
        if category == "heroes":
            singular = "hero"
        else:
            singular = category[:-1] if category.endswith("s") else category
        if stem in (category, singular):
            return category
    return None


def normalize_record(category: str, row: Dict[str, Any], index: int) -> Dict[str, Any]:
    """Map canonical field names to the small set used by the PS1 game."""
    raw_name = row.get("name") or row.get("class") or row.get("title") or ""
    record_id = ascii_text(row.get("id") or slug(raw_name) or f"{category}-{index}", ID_SIZE)
    name = ascii_text(raw_name or record_id, NAME_SIZE)

    if category == "towns":
        atlas = row.get("atlas") if isinstance(row.get("atlas"), dict) else {}
        return {
            "id": record_id,
            "name": name,
            "region": ascii_text(row.get("region"), REGION_SIZE),
            "kind": ascii_text(row.get("type"), KIND_SIZE),
            "description": ascii_text(row.get("description"), TEXT_SIZE),
            "population": integer(row.get("population"), 0, 0, 2147483647),
            "atlas_x": integer(atlas.get("x"), 0, -32768, 32767),
            "atlas_y": integer(atlas.get("y"), 0, -32768, 32767),
        }

    if category == "monsters":
        return {
            "id": record_id,
            "name": name,
            "category": ascii_text(row.get("category"), KIND_SIZE),
            "description": ascii_text(row.get("description"), TEXT_SIZE),
            "hd": integer(row.get("hd"), 1, 0, 32767),
            "ac": integer(row.get("ac"), 0, 0, 32767),
            "speed": integer(row.get("speed"), 0, 0, 32767),
        }

    if category == "heroes":
        return {
            "id": record_id,
            "name": name,
            "class_name": ascii_text(row.get("class") or row.get("class_name") or name, KIND_SIZE),
            "sphere": ascii_text(row.get("sphere"), SMALL_SIZE),
            "description": ascii_text(row.get("description"), TEXT_SIZE),
            "oath": ascii_text(row.get("oath"), TEXT_SIZE),
        }

    if category == "artifacts":
        return {
            "id": record_id,
            "name": name,
            "tier": ascii_text(row.get("tier"), SMALL_SIZE),
            "kind": ascii_text(row.get("type"), KIND_SIZE),
            "power": ascii_text(row.get("power"), TEXT_SIZE),
            "description": ascii_text(row.get("description"), TEXT_SIZE),
        }

    return {
        "id": record_id,
        "name": name,
        "kind": ascii_text(row.get("type"), KIND_SIZE),
        "alignment": ascii_text(row.get("alignment"), KIND_SIZE),
        "leader": ascii_text(row.get("leader"), NAME_SIZE),
        "description": ascii_text(row.get("description"), TEXT_SIZE),
    }


def rows_for_category(document: Any, category: str, path: Path) -> Iterable[Dict[str, Any]]:
    """Yield rows from all supported JSON container layouts."""
    if isinstance(document, list):
        if category_from_filename(path) == category:
            for row in document:
                if isinstance(row, dict):
                    yield row
        return

    if not isinstance(document, dict):
        return

    keys = [category]
    if category == "heroes":
        keys.append("classes")
    for key in keys:
        rows = document.get(key)
        if isinstance(rows, list):
            for row in rows:
                if isinstance(row, dict):
                    yield row

    # A few importers wrap a category list in a generic data array.
    if category_from_filename(path) == category:
        rows = document.get("data")
        if isinstance(rows, list):
            for row in rows:
                if isinstance(row, dict):
                    yield row


# Output field order is also the positional initializer order below.
FIELDS = {
    "towns": (
        ("id", "str", ID_SIZE), ("name", "str", NAME_SIZE),
        ("region", "str", REGION_SIZE), ("kind", "str", KIND_SIZE),
        ("description", "str", TEXT_SIZE), ("population", "int", 0),
        ("atlas_x", "int", 0), ("atlas_y", "int", 0),
    ),
    "monsters": (
        ("id", "str", ID_SIZE), ("name", "str", NAME_SIZE),
        ("category", "str", KIND_SIZE), ("description", "str", TEXT_SIZE),
        ("hd", "int", 0), ("ac", "int", 0), ("speed", "int", 0),
    ),
    "heroes": (
        ("id", "str", ID_SIZE), ("name", "str", NAME_SIZE),
        ("class_name", "str", KIND_SIZE), ("sphere", "str", SMALL_SIZE),
        ("description", "str", TEXT_SIZE), ("oath", "str", TEXT_SIZE),
    ),
    "artifacts": (
        ("id", "str", ID_SIZE), ("name", "str", NAME_SIZE),
        ("tier", "str", SMALL_SIZE), ("kind", "str", KIND_SIZE),
        ("power", "str", TEXT_SIZE), ("description", "str", TEXT_SIZE),
    ),
    "factions": (
        ("id", "str", ID_SIZE), ("name", "str", NAME_SIZE),
        ("kind", "str", KIND_SIZE), ("alignment", "str", KIND_SIZE),
        ("leader", "str", NAME_SIZE), ("description", "str", TEXT_SIZE),
    ),
}

TYPEDEFS = {
    "towns": """typedef struct {
    char id[ALDERICH_LORE_ID_SIZE];
    char name[ALDERICH_LORE_NAME_SIZE];
    char region[ALDERICH_LORE_REGION_SIZE];
    char kind[ALDERICH_LORE_KIND_SIZE];
    char description[ALDERICH_LORE_TEXT_SIZE];
    int32_t population;
    int16_t atlas_x;
    int16_t atlas_y;
} AlderichTown;""",
    "monsters": """typedef struct {
    char id[ALDERICH_LORE_ID_SIZE];
    char name[ALDERICH_LORE_NAME_SIZE];
    char category[ALDERICH_LORE_KIND_SIZE];
    char description[ALDERICH_LORE_TEXT_SIZE];
    int16_t hd;
    int16_t ac;
    int16_t speed;
} AlderichMonster;""",
    "heroes": """typedef struct {
    char id[ALDERICH_LORE_ID_SIZE];
    char name[ALDERICH_LORE_NAME_SIZE];
    char class_name[ALDERICH_LORE_KIND_SIZE];
    char sphere[ALDERICH_LORE_SMALL_SIZE];
    char description[ALDERICH_LORE_TEXT_SIZE];
    char oath[ALDERICH_LORE_TEXT_SIZE];
} AlderichHero;""",
    "artifacts": """typedef struct {
    char id[ALDERICH_LORE_ID_SIZE];
    char name[ALDERICH_LORE_NAME_SIZE];
    char tier[ALDERICH_LORE_SMALL_SIZE];
    char kind[ALDERICH_LORE_KIND_SIZE];
    char power[ALDERICH_LORE_TEXT_SIZE];
    char description[ALDERICH_LORE_TEXT_SIZE];
} AlderichArtifact;""",
    "factions": """typedef struct {
    char id[ALDERICH_LORE_ID_SIZE];
    char name[ALDERICH_LORE_NAME_SIZE];
    char kind[ALDERICH_LORE_KIND_SIZE];
    char alignment[ALDERICH_LORE_KIND_SIZE];
    char leader[ALDERICH_LORE_NAME_SIZE];
    char description[ALDERICH_LORE_TEXT_SIZE];
} AlderichFaction;""",
}

CTYPE = {
    "towns": "AlderichTown",
    "monsters": "AlderichMonster",
    "heroes": "AlderichHero",
    "artifacts": "AlderichArtifact",
    "factions": "AlderichFaction",
}


def collect(data_dir: Path) -> Dict[str, List[Dict[str, Any]]]:
    collected: Dict[str, List[Dict[str, Any]]] = {category: [] for category in CATEGORIES}
    seen: Dict[str, Set[str]] = {category: set() for category in CATEGORIES}
    paths = sorted(data_dir.glob("*.json"))
    if not paths:
        raise ValueError(f"no JSON files found in {data_dir}")

    for path in paths:
        with path.open("r", encoding="utf-8") as handle:
            document = json.load(handle)
        for category in CATEGORIES:
            for row in rows_for_category(document, category, path):
                record = normalize_record(category, row, len(collected[category]))
                if record["id"] in seen[category]:
                    continue
                if len(collected[category]) >= MAX_RECORDS[category]:
                    print(
                        f"warning: {path}: {category} capacity reached; extra rows ignored",
                        file=sys.stderr,
                    )
                    continue
                seen[category].add(record["id"])
                collected[category].append(record)
    return collected


def emit_array(category: str, records: List[Dict[str, Any]]) -> str:
    lines = [
        f"#define ALDERICH_LORE_{category.upper()}_COUNT {len(records)}",
        "",
        f"static const {CTYPE[category]} alderich_lore_{category}[ALDERICH_LORE_MAX_{category.upper()}] = {{",
    ]
    for record in records:
        values = []
        for key, kind, _ in FIELDS[category]:
            if kind == "str":
                values.append(c_string(record.get(key, "")))
            else:
                values.append(str(record.get(key, 0)))
        lines.append("    { " + ", ".join(values) + " },")
    lines.extend(("};", ""))
    return "\n".join(lines)


def generate(collected: Dict[str, List[Dict[str, Any]]]) -> str:
    lines = [
        "/* Generated by tools/json_to_c.py.  Do not edit by hand. */",
        "#ifndef ALDERICH_LORE_DATA_H",
        "#define ALDERICH_LORE_DATA_H",
        "",
        "#include <stdint.h>",
        "",
        f"#define ALDERICH_LORE_ID_SIZE {ID_SIZE}",
        f"#define ALDERICH_LORE_NAME_SIZE {NAME_SIZE}",
        f"#define ALDERICH_LORE_TEXT_SIZE {TEXT_SIZE}",
        f"#define ALDERICH_LORE_REGION_SIZE {REGION_SIZE}",
        f"#define ALDERICH_LORE_KIND_SIZE {KIND_SIZE}",
        f"#define ALDERICH_LORE_SMALL_SIZE {SMALL_SIZE}",
        "",
    ]
    for category in CATEGORIES:
        lines.append(f"#define ALDERICH_LORE_MAX_{category.upper()} {MAX_RECORDS[category]}")
    lines.append("")
    for category in CATEGORIES:
        lines.extend((TYPEDEFS[category], ""))
    for category in CATEGORIES:
        lines.append(emit_array(category, collected[category]))
    lines.append("#endif /* ALDERICH_LORE_DATA_H */")
    lines.append("")
    return "\n".join(lines)


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("data_dir_pos", nargs="?", help="directory containing lore JSON files")
    parser.add_argument("--data-dir", dest="data_dir", help="directory containing lore JSON files")
    parser.add_argument(
        "-o", "--output", default=str(ROOT / "src/generated/lore_data.h"),
        help="generated header path (default: src/generated/lore_data.h)",
    )
    args = parser.parse_args(argv)
    data_dir = Path(args.data_dir or args.data_dir_pos or (ROOT / "data"))
    output = Path(args.output)
    try:
        collected = collect(data_dir)
        output.parent.mkdir(parents=True, exist_ok=True)
        with output.open("w", encoding="utf-8", newline="\n") as handle:
            handle.write(generate(collected))
    except (OSError, ValueError, json.JSONDecodeError) as error:
        parser.exit(1, f"json_to_c: {error}\n")
    counts = ", ".join(f"{category}={len(collected[category])}" for category in CATEGORIES)
    print(f"generated {output} ({counts})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
