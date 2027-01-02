#!/usr/bin/env python3
"""Render a host-side preview of the real C overworld bake.

Instead of reimplementing the heightmap, road and biome math in Python (which
drifts from src/overworld.c), this tool compiles src/overworld.c,
src/ald_math.c and src/world_atlas.c against tiny PS1 SDK stubs on the host,
runs overworld_bake(), and draws assets/overworld_preview.png from the exact
tables the game uses.  Development/verification tool, not shipped.
"""

from __future__ import annotations

import shutil
import subprocess
import sys
import tempfile
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))
from build_atlases import write_rgb_png  # noqa: E402

GRID_N = 33
TILE_N = 32
MARKER_COUNT = 23
SETTLEMENT_COUNT = 16
SCALE = 8

# Mirrors ow_map_color[] in src/render.c.
BIOME_NAMES = [
    "grass", "forest", "water_deep", "water_shallow", "water_foam", "shore",
    "road", "road_worn", "road_moss", "road_moss_worn", "rock", "rock_snow",
    "ash", "ash_bone",
]
BIOME_COLORS = [
    (56, 102, 48), (32, 60, 34), (26, 52, 92), (38, 76, 122),
    (66, 116, 156), (122, 114, 90), (118, 112, 98), (104, 98, 86),
    (88, 102, 64), (84, 90, 62), (98, 94, 88), (158, 154, 142),
    (114, 110, 102), (140, 136, 124),
]

STUB_PSXGTE_H = """\
#ifndef STUB_PSXGTE_H
#define STUB_PSXGTE_H
#include <math.h>
#include <stdint.h>
/* PSn00bSDK GTE sine/cosine: 1.12 angle -> 1.12 result.  Host-only stub. */
static inline int32_t isin(int32_t angle) {
    return (int32_t)lround(sin((double)angle * 3.14159265358979323846 / 2048.0) * 4096.0);
}
static inline int32_t icos(int32_t angle) {
    return (int32_t)lround(cos((double)angle * 3.14159265358979323846 / 2048.0) * 4096.0);
}
#endif
"""

STUB_PSXPAD_H = """\
#ifndef STUB_PSXPAD_H
#define STUB_PSXPAD_H
#define PAD_UP      (1 << 12)
#define PAD_DOWN    (1 << 13)
#define PAD_LEFT    (1 << 14)
#define PAD_RIGHT   (1 << 15)
#define PAD_L1      (1 << 10)
#define PAD_START   (1 << 11)
#endif
"""

HARNESS_C = """\
#include <stdio.h>
#include "overworld.h"
#include "world_atlas.h"

int main(void) {
    int i, j, k;
    overworld_bake();
    for (j = 0; j < ALD_OW_GRID_N; ++j) {
        for (i = 0; i < ALD_OW_GRID_N; ++i) {
            printf("h %d %d %d\\n", i, j,
                   overworld_heights()[j * ALD_OW_GRID_N + i]);
        }
    }
    for (j = 0; j < ALD_OW_TILE_N; ++j) {
        for (i = 0; i < ALD_OW_TILE_N; ++i) {
            k = j * ALD_OW_TILE_N + i;
            printf("t %d %d %d %d %d %d\\n", i, j,
                   overworld_tile_biome()[k],
                   overworld_tile_cell_col()[k],
                   overworld_tile_cell_row()[k],
                   overworld_tile_shade()[k]);
        }
    }
    for (i = 0; i < ALD_OW_MARKER_COUNT; ++i) {
        const AldOverworldMarker *m = &overworld_markers()[i];
        printf("m %d %d %d %d %s\\n", m->atlas_x, m->atlas_y,
               m->world_x, m->world_z, m->name != NULL ? m->name : "");
    }
    return 0;
}
"""


def run_bake() -> tuple[list[list[int]], list[list[int]], list[tuple]]:
    """Compile and execute the C bake, returning heights, biomes and markers."""
    cc = shutil.which("cc") or shutil.which("gcc") or shutil.which("clang")
    if cc is None:
        raise RuntimeError("no host C compiler found (need cc, gcc or clang)")

    with tempfile.TemporaryDirectory(prefix="alderich-preview-") as tmp:
        tmp_path = Path(tmp)
        (tmp_path / "psxgte.h").write_text(STUB_PSXGTE_H, encoding="utf-8")
        (tmp_path / "psxpad.h").write_text(STUB_PSXPAD_H, encoding="utf-8")
        (tmp_path / "harness.c").write_text(HARNESS_C, encoding="utf-8")
        binary = tmp_path / "bake"
        subprocess.run(
            [
                cc, "-std=c11", "-O2", "-Wall", "-Wextra",
                "-I", str(tmp_path),
                "-I", str(ROOT / "src"),
                "-I", str(ROOT / "src" / "generated"),
                "-o", str(binary),
                str(tmp_path / "harness.c"),
                str(ROOT / "src" / "overworld.c"),
                str(ROOT / "src" / "ald_math.c"),
                str(ROOT / "src" / "world_atlas.c"),
                "-lm",
            ],
            check=True,
        )
        output = subprocess.run(
            [str(binary)], check=True, capture_output=True, text=True
        ).stdout

    heights = [[0] * GRID_N for _ in range(GRID_N)]
    biomes = [[0] * TILE_N for _ in range(TILE_N)]
    markers: list[tuple] = []
    for line in output.splitlines():
        parts = line.split(" ", 5)
        kind = parts[0]
        if kind == "h":
            heights[int(parts[2])][int(parts[1])] = int(parts[3])
        elif kind == "t":
            biomes[int(parts[2])][int(parts[1])] = int(parts[3])
        elif kind == "m":
            markers.append(
                (int(parts[1]), int(parts[2]), int(parts[3]), int(parts[4]),
                 parts[5] if len(parts) > 5 else "")
            )
    if (len(markers) != MARKER_COUNT or
            any(len(row) != GRID_N for row in heights) or
            any(len(row) != TILE_N for row in biomes)):
        raise RuntimeError("unexpected C bake output")
    return heights, biomes, markers


def main() -> None:
    heights, biomes, markers = run_bake()

    flat_heights = [h for row in heights for h in row]
    print("min height %d, max height %d" % (min(flat_heights), max(flat_heights)))
    for atlas_x, atlas_y, wx, wz, name in markers[:SETTLEMENT_COUNT]:
        h = heights[(wz + 800) // 50][(wx + 800) // 50]
        print("%-28s atlas(%3d,%3d) world(%5d,%5d) h=%4d %s" %
              (name, atlas_x, atlas_y, wx, wz, h,
               "WATER!" if h <= 0 else "ok"))
    counts = Counter(b for row in biomes for b in row)
    road_tiles = sum(counts[b] for b in (6, 7, 8, 9))
    print("road tiles %d" % road_tiles)
    for b in sorted(counts):
        print("biome %-14s %4d" % (BIOME_NAMES[b], counts[b]))

    size = TILE_N * SCALE
    img = [(0, 0, 0)] * (size * size)
    for j in range(TILE_N):
        for i in range(TILE_N):
            color = BIOME_COLORS[biomes[j][i]]
            for dy in range(SCALE):
                for dx in range(SCALE):
                    img[(j * SCALE + dy) * size + i * SCALE + dx] = color

    def setpix(x: int, y: int, color: tuple[int, int, int]) -> None:
        if 0 <= x < size and 0 <= y < size:
            img[y * size + x] = color

    for index, (atlas_x, atlas_y, _, _, _) in enumerate(markers):
        px = (atlas_x * size) // 100
        py = (atlas_y * size) // 100
        if index < SETTLEMENT_COUNT:
            for dy in (-1, 0, 1):
                for dx in (-1, 0, 1):
                    setpix(px + dx, py + dy, (255, 255, 255))
        else:
            setpix(px, py, (255, 60, 60))
            for d in (-1, 1):
                setpix(px + d, py, (255, 60, 60))
                setpix(px, py + d, (255, 60, 60))

    out = ROOT / "assets" / "overworld_preview.png"
    write_rgb_png(out, size, size, img)
    print("wrote %s" % out)


if __name__ == "__main__":
    main()
