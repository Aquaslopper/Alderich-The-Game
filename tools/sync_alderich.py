#!/usr/bin/env python3
"""Synchronise canonical Alderich world data and compile it into C tables.

Two jobs, one tool:

  fetch   Download AGENTS.md and data/*.json from the canonical world source
          (https://github.com/Aquaslopper/Alderich) into data/upstream/, along
          with a source.json manifest recording the upstream blob SHAs.

  compile Read the checked-in data/upstream/*.json snapshot and emit compact,
          fixed-size C lookup tables (src/generated/world_atlas_data.h) that
          preserve the exact canonical atlas coordinates (schematic 0-100
          percentages) for every settlement and its major landmarks.

The game has no runtime JSON parser and no gameplay heap, so all coordinates
and names are baked into const arrays at build time.  Coordinates are kept as
the upstream schematic percentages verbatim; the overworld renderer derives
its own fixed-point world scale from them later.

Usage:
    python3 tools/sync_alderich.py fetch
    python3 tools/sync_alderich.py compile \
        --data-dir data/upstream --output src/generated/world_atlas_data.h
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import unicodedata
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Set


ROOT = Path(__file__).resolve().parent.parent
UPSTREAM_REPO = "Aquaslopper/Alderich"
UPSTREAM_API = f"https://api.github.com/repos/{UPSTREAM_REPO}"
UPSTREAM_REF = "main"
USER_AGENT = "alderich-ps1-sync/1.0"

DEFAULT_DATA_DIR = ROOT / "data/upstream"
DEFAULT_OUTPUT = ROOT / "src/generated/world_atlas_data.h"

# Only the geographic categories belong in the world atlas.  Bestiary and
# relic lore are compiled separately by tools/json_to_c.py.
REQUIRED_FILES = ("towns.json", "ruins.json")

MAX_SETTLEMENTS = 32
MAX_LANDMARKS = 64
MAX_RUINS = 32
MAX_REGIONS = 32

# Every string is truncated to its destination array, including the terminator.
ID_SIZE = 32
NAME_SIZE = 48
REGION_SIZE = 32
KIND_SIZE = 24
TEXT_SIZE = 96


# ---------------------------------------------------------------------------
# Fetch
# ---------------------------------------------------------------------------

def _api_request(url: str, raw: bool) -> bytes:
    headers = {"User-Agent": USER_AGENT}
    headers["Accept"] = "application/vnd.github.raw" if raw else "application/vnd.github+json"
    request = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(request, timeout=60) as response:
        return response.read()


def _fetch_text(remote_path: str, destination: Path, manifest: Dict[str, Any],
                sha: Optional[str] = None) -> None:
    payload = _api_request(f"{UPSTREAM_API}/contents/{remote_path}", raw=True)
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_bytes(payload)
    manifest["files"].append(
        {"path": remote_path, "local": str(destination.relative_to(ROOT)),
         "sha": sha, "bytes": len(payload)}
    )


def fetch(data_dir: Path) -> None:
    """Download the canonical world snapshot into data/upstream/."""
    data_dir.mkdir(parents=True, exist_ok=True)
    manifest: Dict[str, Any] = {"repo": UPSTREAM_REPO, "ref": UPSTREAM_REF, "files": []}

    listing = json.loads(_api_request(f"{UPSTREAM_API}/contents/data", raw=False).decode("utf-8"))
    if not isinstance(listing, list):
        raise ValueError("upstream data/ listing was not a JSON array")

    root_listing = json.loads(_api_request(f"{UPSTREAM_API}/contents", raw=False).decode("utf-8"))
    agents_sha = next(
        (entry.get("sha") for entry in root_listing
         if isinstance(entry, dict) and entry.get("path") == "AGENTS.md"),
        None,
    )
    _fetch_text("AGENTS.md", data_dir / "AGENTS.md", manifest, agents_sha)
    fetched = 0
    for item in sorted(listing, key=lambda entry: entry.get("path", "")):
        name = item.get("name", "")
        if item.get("type") != "file" or not name.endswith(".json"):
            continue
        _fetch_text(f"data/{name}", data_dir / name, manifest, item.get("sha"))
        fetched += 1
    if fetched == 0:
        raise ValueError("upstream data/ contained no JSON files")

    (data_dir / "source.json").write_text(
        json.dumps(manifest, indent=2, sort_keys=True) + "\n", encoding="utf-8"
    )
    print(f"fetched {fetched} data files into {data_dir}")


# ---------------------------------------------------------------------------
# Compile helpers (same discipline as tools/json_to_c.py)
# ---------------------------------------------------------------------------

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


def integer(value: Any, default: int, low: int, high: int) -> int:
    if isinstance(value, bool):
        value = int(value)
    try:
        number = int(value)
    except (TypeError, ValueError, OverflowError):
        number = default
    return max(low, min(high, number))


def load_json(data_dir: Path, name: str) -> Dict[str, Any]:
    path = data_dir / name
    with path.open("r", encoding="utf-8") as handle:
        document = json.load(handle)
    if not isinstance(document, dict):
        raise ValueError(f"{path}: expected a JSON object at the top level")
    return document


def rows(document: Dict[str, Any], key: str) -> List[Dict[str, Any]]:
    rows_raw = document.get(key)
    if not isinstance(rows_raw, list):
        raise ValueError(f"missing '{key}' array")
    return [row for row in rows_raw if isinstance(row, dict)]


# ---------------------------------------------------------------------------
# Compile
# ---------------------------------------------------------------------------

def collect(data_dir: Path) -> Dict[str, List[Dict[str, Any]]]:
    missing = [name for name in REQUIRED_FILES if not (data_dir / name).is_file()]
    if missing:
        raise ValueError(f"missing upstream data file(s) in {data_dir}: {', '.join(missing)}")

    towns_doc = load_json(data_dir, "towns.json")
    ruins_doc = load_json(data_dir, "ruins.json")
    towns = rows(towns_doc, "towns")
    ruins = rows(ruins_doc, "ruins")
    if not towns:
        raise ValueError("towns.json contains no settlements")

    settlements: List[Dict[str, Any]] = []
    landmarks: List[Dict[str, Any]] = []
    landmark_names: Set[str] = set()
    regions: List[Dict[str, Any]] = []
    region_index: Dict[str, int] = {}

    def region_slot(name: str) -> Dict[str, Any]:
        if name not in region_index:
            if len(regions) >= MAX_REGIONS:
                raise ValueError(f"region capacity exceeded ({MAX_REGIONS})")
            region_index[name] = len(regions)
            regions.append({"name": name, "settlement_count": 0})
        return regions[region_index[name]]

    for index, row in enumerate(towns):
        if len(settlements) >= MAX_SETTLEMENTS:
            raise ValueError(f"settlement capacity exceeded ({MAX_SETTLEMENTS})")
        raw_name = row.get("name") or row.get("id") or f"settlement-{index}"
        record_id = ascii_text(row.get("id") or slug(raw_name), ID_SIZE)
        name = ascii_text(raw_name, NAME_SIZE)
        region = ascii_text(row.get("region"), REGION_SIZE)
        atlas = row.get("atlas") if isinstance(row.get("atlas"), dict) else {}
        atlas_x = integer(atlas.get("x"), 0, 0, 100)
        atlas_y = integer(atlas.get("y"), 0, 0, 100)

        settlements.append(
            {
                "id": record_id,
                "name": name,
                "region": region,
                "kind": ascii_text(row.get("type"), KIND_SIZE),
                "description": ascii_text(row.get("description"), TEXT_SIZE),
                "population": integer(row.get("population"), 0, 0, 2147483647),
                "atlas_x": atlas_x,
                "atlas_y": atlas_y,
            }
        )
        region_slot(region)["settlement_count"] += 1

        notable = row.get("notable")
        if isinstance(notable, list):
            for entry in notable:
                landmark_name = ascii_text(entry, NAME_SIZE)
                if not landmark_name or landmark_name.lower() in landmark_names:
                    continue
                if len(landmarks) >= MAX_LANDMARKS:
                    raise ValueError(f"landmark capacity exceeded ({MAX_LANDMARKS})")
                landmark_names.add(landmark_name.lower())
                landmarks.append(
                    {
                        "id": slug(landmark_name) or f"landmark-{len(landmarks)}",
                        "name": landmark_name,
                        "settlement_id": record_id,
                        "atlas_x": atlas_x,
                        "atlas_y": atlas_y,
                    }
                )

    ruin_records: List[Dict[str, Any]] = []
    for index, row in enumerate(ruins):
        if len(ruin_records) >= MAX_RUINS:
            raise ValueError(f"ruin capacity exceeded ({MAX_RUINS})")
        raw_name = row.get("name") or row.get("id") or f"ruin-{index}"
        ruin_records.append(
            {
                "id": ascii_text(row.get("id") or slug(raw_name), ID_SIZE),
                "name": ascii_text(raw_name, NAME_SIZE),
                "region": ascii_text(row.get("region"), REGION_SIZE),
                "description": ascii_text(row.get("description"), TEXT_SIZE),
                "threat": integer(row.get("threat"), 0, 0, 32767),
            }
        )

    realm = ascii_text(towns_doc.get("realm"), NAME_SIZE)
    return {
        "realm": realm,
        "settlements": settlements,
        "landmarks": landmarks,
        "ruins": ruin_records,
        "regions": regions,
    }


TYPEDEFS = """typedef struct {
    char id[ALDERICH_WORLD_ID_SIZE];
    char name[ALDERICH_WORLD_NAME_SIZE];
    char region[ALDERICH_WORLD_REGION_SIZE];
    char kind[ALDERICH_WORLD_KIND_SIZE];
    char description[ALDERICH_WORLD_TEXT_SIZE];
    int32_t population;
    int16_t atlas_x;
    int16_t atlas_y;
} AlderichWorldSettlement;

typedef struct {
    char id[ALDERICH_WORLD_ID_SIZE];
    char name[ALDERICH_WORLD_NAME_SIZE];
    char settlement_id[ALDERICH_WORLD_ID_SIZE];
    int16_t atlas_x;
    int16_t atlas_y;
} AlderichWorldLandmark;

typedef struct {
    char id[ALDERICH_WORLD_ID_SIZE];
    char name[ALDERICH_WORLD_NAME_SIZE];
    char region[ALDERICH_WORLD_REGION_SIZE];
    char description[ALDERICH_WORLD_TEXT_SIZE];
    int16_t threat;
} AlderichWorldRuin;

typedef struct {
    char name[ALDERICH_WORLD_REGION_SIZE];
    int16_t settlement_count;
} AlderichWorldRegion;"""

FIELDS = {
    "settlements": (
        ("id", "str"), ("name", "str"), ("region", "str"), ("kind", "str"),
        ("description", "str"), ("population", "int"), ("atlas_x", "int"), ("atlas_y", "int"),
    ),
    "landmarks": (
        ("id", "str"), ("name", "str"), ("settlement_id", "str"),
        ("atlas_x", "int"), ("atlas_y", "int"),
    ),
    "ruins": (
        ("id", "str"), ("name", "str"), ("region", "str"),
        ("description", "str"), ("threat", "int"),
    ),
    "regions": (
        ("name", "str"), ("settlement_count", "int"),
    ),
}

CTYPE = {
    "settlements": "AlderichWorldSettlement",
    "landmarks": "AlderichWorldLandmark",
    "ruins": "AlderichWorldRuin",
    "regions": "AlderichWorldRegion",
}

ARRAY = {
    "settlements": "alderich_world_settlements",
    "landmarks": "alderich_world_landmarks",
    "ruins": "alderich_world_ruins",
    "regions": "alderich_world_regions",
}

COUNT = {
    "settlements": "ALDERICH_WORLD_SETTLEMENT_COUNT",
    "landmarks": "ALDERICH_WORLD_LANDMARK_COUNT",
    "ruins": "ALDERICH_WORLD_RUIN_COUNT",
    "regions": "ALDERICH_WORLD_REGION_COUNT",
}

CAPACITY = {
    "settlements": "ALDERICH_WORLD_MAX_SETTLEMENTS",
    "landmarks": "ALDERICH_WORLD_MAX_LANDMARKS",
    "ruins": "ALDERICH_WORLD_MAX_RUINS",
    "regions": "ALDERICH_WORLD_MAX_REGIONS",
}


def emit_array(category: str, records: List[Dict[str, Any]]) -> str:
    lines = [
        f"#define {COUNT[category]} {len(records)}",
        "",
        f"static const {CTYPE[category]} {ARRAY[category]}[{CAPACITY[category]}] = {{",
    ]
    for record in records:
        values = []
        for key, kind in FIELDS[category]:
            if kind == "str":
                values.append(c_string(record.get(key, "")))
            else:
                values.append(str(record.get(key, 0)))
        lines.append("    { " + ", ".join(values) + " },")
    lines.extend(("};", ""))
    return "\n".join(lines)


def generate(collected: Dict[str, List[Dict[str, Any]]]) -> str:
    lines = [
        "/* Generated by tools/sync_alderich.py.  Do not edit by hand. */",
        "/* Source: https://github.com/Aquaslopper/Alderich (data/upstream snapshot). */",
        "#ifndef ALDERICH_WORLD_ATLAS_DATA_H",
        "#define ALDERICH_WORLD_ATLAS_DATA_H",
        "",
        "#include <stdint.h>",
        "",
        f"#define ALDERICH_WORLD_REALM \"{collected['realm']}\"",
        "",
        f"#define ALDERICH_WORLD_ID_SIZE {ID_SIZE}",
        f"#define ALDERICH_WORLD_NAME_SIZE {NAME_SIZE}",
        f"#define ALDERICH_WORLD_REGION_SIZE {REGION_SIZE}",
        f"#define ALDERICH_WORLD_KIND_SIZE {KIND_SIZE}",
        f"#define ALDERICH_WORLD_TEXT_SIZE {TEXT_SIZE}",
        "",
        f"#define ALDERICH_WORLD_MAX_SETTLEMENTS {MAX_SETTLEMENTS}",
        f"#define ALDERICH_WORLD_MAX_LANDMARKS {MAX_LANDMARKS}",
        f"#define ALDERICH_WORLD_MAX_RUINS {MAX_RUINS}",
        f"#define ALDERICH_WORLD_MAX_REGIONS {MAX_REGIONS}",
        "",
        "/* atlas_x / atlas_y are the canonical schematic percentages (0-100) */",
        "/* from the upstream Atlas; they are preserved verbatim. */",
        TYPEDEFS,
        "",
    ]
    for category in ("settlements", "landmarks", "ruins", "regions"):
        lines.append(emit_array(category, collected[category]))
    lines.append("#endif /* ALDERICH_WORLD_ATLAS_DATA_H */")
    lines.append("")
    return "\n".join(lines)


def compile_atlas(data_dir: Path, output: Path) -> Dict[str, List[Dict[str, Any]]]:
    collected = collect(data_dir)
    output.parent.mkdir(parents=True, exist_ok=True)
    with output.open("w", encoding="utf-8", newline="\n") as handle:
        handle.write(generate(collected))
    return collected


# ---------------------------------------------------------------------------
# Entry point
# ---------------------------------------------------------------------------

def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("action", nargs="?", default="compile", choices=("fetch", "compile"),
                        help="fetch upstream data, or compile the snapshot (default: compile)")
    parser.add_argument("--data-dir", default=str(DEFAULT_DATA_DIR),
                        help=f"upstream snapshot directory (default: {DEFAULT_DATA_DIR})")
    parser.add_argument("-o", "--output", default=str(DEFAULT_OUTPUT),
                        help=f"generated header path (default: {DEFAULT_OUTPUT})")
    parser.add_argument("--fetch", action="store_true",
                        help="run fetch before compile")
    args = parser.parse_args(argv)

    data_dir = Path(args.data_dir)
    output = Path(args.output)
    collected: Optional[Dict[str, List[Dict[str, Any]]]] = None

    try:
        if args.action == "fetch" or args.fetch:
            fetch(data_dir)
        if args.action == "compile" or args.fetch:
            collected = compile_atlas(data_dir, output)
    except (OSError, ValueError, KeyError, json.JSONDecodeError, urllib.error.URLError) as error:
        parser.exit(1, f"sync_alderich: {error}\n")

    if collected is not None:
        counts = ", ".join(f"{category}={len(collected[category])}" for category in
                           ("settlements", "landmarks", "ruins", "regions"))
        print(f"generated {output} ({counts})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
