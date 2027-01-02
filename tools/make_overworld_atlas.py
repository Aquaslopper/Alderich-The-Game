#!/usr/bin/env python3
"""Synthesize the Overworld master sheets (terrain tiles + landmark icons).

The character sheets in assets/atlases/ are AI-generated bitmaps, but a
tileable overworld cannot be produced that way: a 4x4 terrain grid has to land
on exact 64x64 texel boundaries and share one 15-colour CLUT across grass,
water, rock, ash and cobblestone.  This tool therefore paints both sheets
deterministically with integer value noise and a fixed gothic palette.
tools/build_atlases.py then runs the identical chroma-key / margin-trim /
median-cut CLUT pipeline over the result, so the CI freshness check covers the
overworld exactly like every other atlas.

  assets/atlases/overworld_atlas.png        4x4 cells of 64x64, opaque
  assets/atlases/overworld_icons_atlas.png  4x1 cells of 64x64, #FF00FF key

Terrain grid (row, col) -> cell:

  row 0 land    grass A, grass B, forest floor A, forest floor B
  row 1 water   deep water, shallow water, foaming water, shore surf
  row 2 road    cobble A, cobble B, mossy cobble, worn cobble
  row 3 rock    mountain rock A, mountain rock B, Mournlands ash A, ash B
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from build_atlases import RGB, write_rgb_png  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
ATLAS_DIR = ROOT / "assets" / "atlases"

CELL = 64
TERRAIN_COLS = 4
TERRAIN_ROWS = 4
ICON_COLS = 4
ICON_ROWS = 1

MAGENTA = (255, 0, 255)

# Exactly 15 opaque colours: build_atlases.py reserves index 0 for transparent
# and median-cuts the rest, so the sheet must not introduce a 16th hue.
GRASS_D = (44, 82, 42)
GRASS = (60, 106, 52)
GRASS_L = (84, 136, 64)
FOREST_D = (30, 52, 36)
FOREST = (46, 76, 42)
ROCK_D = (70, 66, 62)
ROCK = (102, 98, 92)
ASH_D = (84, 80, 76)
ASH = (118, 114, 108)
WATER_D = (24, 50, 84)
WATER = (36, 72, 114)
WATER_L = (62, 108, 148)
ROAD_D = (84, 78, 70)
ROAD = (118, 112, 102)
BONE = (168, 164, 152)

# Landmark icon palette (separate sheet, separate CLUT).
I_STONE_D = (70, 66, 62)
I_STONE = (106, 102, 96)
I_SLATE = (46, 62, 88)
I_WALL = (152, 144, 128)
I_WOOD = (94, 66, 46)
I_GOLD = (216, 168, 54)
I_BONE = (198, 194, 182)
I_MOSS = (68, 94, 56)


# ---------------------------------------------------------------------------
# Deterministic integer value noise
# ---------------------------------------------------------------------------

def _hash(x: int, y: int, seed: int) -> int:
    h = (x * 374761393 + y * 668265263 + seed * 2246822519) & 0xFFFFFFFF
    h = ((h ^ (h >> 13)) * 1274126177) & 0xFFFFFFFF
    h ^= h >> 16
    return h & 0xFFFF


def _smooth(t: int) -> int:
    """smoothstep on t in 0..1024, result 0..1024."""
    return (t * t * (3072 - 2 * t)) >> 20


def _noise(x: int, y: int, cell: int, seed: int) -> int:
    """Bilinear value noise in 0..1023 over a lattice spaced `cell` texels."""
    fx = x // cell
    fy = y // cell
    tx = ((x - fx * cell) * 1024) // cell
    ty = ((y - fy * cell) * 1024) // cell
    sx = _smooth(tx)
    sy = _smooth(ty)
    a = _hash(fx, fy, seed) & 1023
    b = _hash(fx + 1, fy, seed) & 1023
    c = _hash(fx, fy + 1, seed) & 1023
    d = _hash(fx + 1, fy + 1, seed) & 1023
    top = a + ((b - a) * sx >> 10)
    bot = c + ((d - c) * sx >> 10)
    return top + ((bot - top) * sy >> 10)


# ---------------------------------------------------------------------------
# Tiny raster canvas
# ---------------------------------------------------------------------------

class Canvas:
    def __init__(self, width: int, height: int, bg: RGB) -> None:
        self.w = width
        self.h = height
        self.px = [[bg] * width for _ in range(height)]

    def set(self, x: int, y: int, color: RGB) -> None:
        if 0 <= x < self.w and 0 <= y < self.h:
            self.px[y][x] = color

    def rect(self, x0: int, y0: int, x1: int, y1: int, color: RGB) -> None:
        for y in range(max(0, y0), min(self.h - 1, y1) + 1):
            for x in range(max(0, x0), min(self.w - 1, x1) + 1):
                self.px[y][x] = color

    def disc(self, cx: int, cy: int, r: int, color: RGB) -> None:
        for y in range(cy - r, cy + r + 1):
            for x in range(cx - r, cx + r + 1):
                if (x - cx) * (x - cx) + (y - cy) * (y - cy) <= r * r:
                    self.set(x, y, color)

    def tri(self, p0, p1, p2, color: RGB) -> None:
        minx = max(0, min(p0[0], p1[0], p2[0]))
        maxx = min(self.w - 1, max(p0[0], p1[0], p2[0]))
        miny = max(0, min(p0[1], p1[1], p2[1]))
        maxy = min(self.h - 1, max(p0[1], p1[1], p2[1]))

        def sign(a, b, p):
            return (p[0] - b[0]) * (a[1] - b[1]) - (a[0] - b[0]) * (p[1] - b[1])

        for y in range(miny, maxy + 1):
            for x in range(minx, maxx + 1):
                p = (x, y)
                s0 = sign(p0, p1, p)
                s1 = sign(p1, p2, p)
                s2 = sign(p2, p0, p)
                if ((s0 >= 0 and s1 >= 0 and s2 >= 0) or
                        (s0 <= 0 and s1 <= 0 and s2 <= 0)):
                    self.px[y][x] = color

    def line(self, x0: int, y0: int, x1: int, y1: int, color: RGB) -> None:
        steps = max(abs(x1 - x0), abs(y1 - y0), 1)
        for i in range(steps + 1):
            t = (i * 1024) // steps
            self.set(x0 + ((x1 - x0) * t >> 10), y0 + ((y1 - y0) * t >> 10),
                     color)

    def to_list(self):
        return [c for row in self.px for c in row]


# ---------------------------------------------------------------------------
# Terrain tiles
# ---------------------------------------------------------------------------

def _speckle(c: Canvas, seed: int, count: int, colors, cell: int = 1) -> None:
    for i in range(count):
        x = _hash(i, seed, 3) % CELL
        y = _hash(i, seed, 5) % CELL
        c.rect(x, y, x + cell - 1, y + cell - 1, colors[i % len(colors)])


def tile_grass(c: Canvas, seed: int, flowers: bool = False) -> None:
    for y in range(CELL):
        for x in range(CELL):
            n = _noise(x, y, 9, seed)
            if n < 210:
                c.set(x, y, GRASS_D)
            elif n < 760:
                c.set(x, y, GRASS)
            else:
                c.set(x, y, GRASS_L)
    # Blades: short vertical strokes so the sward reads as grass, not felt.
    for i in range(26):
        x = _hash(i, seed, 7) % CELL
        y = _hash(i, seed, 11) % CELL
        c.set(x, y, GRASS_L)
        c.set(x, (y + 1) % CELL, GRASS_L)
        if i & 1:
            c.set(x, (y + 2) % CELL, GRASS)
    _speckle(c, seed, 10, [FOREST_D, GRASS_D])
    if flowers:
        _speckle(c, seed + 31, 12, [BONE, GRASS_L])


def tile_forest(c: Canvas, seed: int, moss: bool = False) -> None:
    for y in range(CELL):
        for x in range(CELL):
            n = _noise(x, y, 7, seed)
            if n < 300:
                c.set(x, y, FOREST_D)
            elif n < 780:
                c.set(x, y, FOREST)
            else:
                c.set(x, y, GRASS_D)
    # Leaf litter and fallen twigs.
    _speckle(c, seed, 34, [GRASS_D, FOREST_D, ROAD_D])
    for i in range(7):
        x = _hash(i, seed, 17) % CELL
        y = _hash(i, seed, 19) % CELL
        c.line(x, y, (x + 5) % CELL, (y + 3) % CELL, ROAD_D)
    if moss:
        _speckle(c, seed + 53, 22, [GRASS, GRASS_D])


def tile_rock(c: Canvas, seed: int, snow: bool = False) -> None:
    for y in range(CELL):
        for x in range(CELL):
            n = _noise(x, y, 11, seed)
            if n < 260:
                c.set(x, y, ROCK_D)
            elif n < 800:
                c.set(x, y, ROCK)
            else:
                c.set(x, y, ASH)
    # Cracks run roughly vertically, like a scree face.
    for i in range(6):
        x = _hash(i, seed, 23) % CELL
        y0 = _hash(i, seed, 29) % (CELL // 2)
        c.line(x, y0, (x + 4) % CELL, y0 + 22, ROCK_D)
    _speckle(c, seed, 16, [ROCK_D, ASH_D])
    if snow:
        _speckle(c, seed + 71, 26, [BONE, WATER_L])


def tile_ash(c: Canvas, seed: int, bone: bool = False) -> None:
    for y in range(CELL):
        for x in range(CELL):
            n = _noise(x, y, 8, seed)
            if n < 320:
                c.set(x, y, ASH_D)
            elif n < 820:
                c.set(x, y, ASH)
            else:
                c.set(x, y, ROCK)
    _speckle(c, seed, 24, [ROCK_D, ASH_D])
    if bone:
        # Bone flecks and half-buried rubble.
        _speckle(c, seed + 97, 20, [BONE, ASH])
        for i in range(5):
            x = _hash(i, seed, 37) % (CELL - 6)
            y = _hash(i, seed, 41) % (CELL - 4)
            c.rect(x, y, x + 5, y + 3, ASH_D)


def tile_water(c: Canvas, seed: int, deep: bool, foam: bool = False) -> None:
    base, band, sparkle = (
        (WATER_D, WATER, WATER_L) if deep else (WATER, WATER_L, BONE))
    for y in range(CELL):
        for x in range(CELL):
            n = _noise(x, y, 12, seed)
            c.set(x, y, base if n < 700 else band)
    # Swell bands run horizontally, broken by noise so they never look tiled.
    for i in range(5):
        y = (_hash(i, seed, 43) % CELL)
        for x in range(CELL):
            if _noise(x, y, 6, seed + 3) > 260:
                c.set(x, y, band)
    _speckle(c, seed, 8, [sparkle])
    if foam:
        for i in range(4):
            y = 6 + i * 15
            for x in range(CELL):
                if _noise(x, y, 5, seed + 11) > 620:
                    c.set(x, y, BONE)
                    c.set(x, y + 1, WATER_L)


def tile_shore(c: Canvas, seed: int) -> None:
    tile_water(c, seed, deep=False, foam=True)
    # Wet sand / shingle band along the top edge of the cell.
    for y in range(10):
        for x in range(CELL):
            n = _noise(x, y, 5, seed + 5)
            if n > 430:
                c.set(x, y, ROAD)
            elif n > 250:
                c.set(x, y, ROAD_D)


def tile_road(c: Canvas, seed: int, moss: bool = False, worn: bool = False) -> None:
    """Interlocking 16x8 flagstones with 1px mortar, seamless at cell edges."""
    c.rect(0, 0, CELL - 1, CELL - 1, ROAD_D)
    for row in range(CELL // 8):
        y = row * 8
        offset = 4 if row & 1 else 0
        for col in range(-1, CELL // 16 + 2):
            x = col * 16 + offset
            tone = ROAD if (_hash(col + 8, row, seed) & 3) else ROAD_D
            if not worn and (_hash(col + 8, row, seed + 3) & 7) == 0:
                tone = BONE
            if worn and (_hash(col + 8, row, seed + 5) & 1):
                tone = ROAD_D
            c.rect(x + 1, y + 1, x + 14, y + 7, tone)
    if moss:
        _speckle(c, seed + 131, 26, [GRASS_D, GRASS])


def build_terrain_cell(col: int, row: int) -> Canvas:
    c = Canvas(CELL, CELL, GRASS)
    seed = 1000 + row * 16 + col
    if row == 0:
        if col == 0:
            tile_grass(c, seed)
        elif col == 1:
            tile_grass(c, seed, flowers=True)
        elif col == 2:
            tile_forest(c, seed)
        else:
            tile_forest(c, seed, moss=True)
    elif row == 1:
        if col == 0:
            tile_water(c, seed, deep=True)
        elif col == 1:
            tile_water(c, seed, deep=False)
        elif col == 2:
            tile_water(c, seed, deep=False, foam=True)
        else:
            tile_shore(c, seed)
    elif row == 2:
        if col == 0:
            tile_road(c, seed)
        elif col == 1:
            tile_road(c, seed, worn=True)
        elif col == 2:
            tile_road(c, seed, moss=True)
        else:
            tile_road(c, seed, worn=True, moss=True)
    else:
        if col == 0:
            tile_rock(c, seed)
        elif col == 1:
            tile_rock(c, seed, snow=True)
        elif col == 2:
            tile_ash(c, seed)
        else:
            tile_ash(c, seed, bone=True)
    return c


# ---------------------------------------------------------------------------
# Landmark icons (drawn on #FF00FF so build_atlases keys them out)
# ---------------------------------------------------------------------------

def icon_tower(c: Canvas) -> None:
    # Slate cap, stone shaft, battlement teeth, a lit window and a door.
    c.tri((16, 22), (48, 22), (32, 4), I_SLATE)
    c.rect(20, 22, 44, 25, I_SLATE)
    c.rect(22, 26, 42, 58, I_STONE)
    for x in range(22, 43, 6):
        c.rect(x, 26, x + 3, 31, I_STONE_D)
    c.rect(22, 44, 42, 58, I_STONE_D)
    for y in range(34, 44):
        for x in range(24, 41):
            if (x + y) & 1:
                c.set(x, y, I_STONE)
    c.rect(29, 34, 35, 40, I_GOLD)
    c.rect(28, 50, 36, 58, I_WOOD)
    c.rect(30, 46, 34, 49, I_STONE_D)


def icon_village(c: Canvas) -> None:
    # Three timber-and-stone cottages, the middle one tallest.
    for x0, x1, top, wall in ((4, 24, 34, I_WALL),
                              (24, 44, 26, I_WALL),
                              (44, 61, 38, I_WALL)):
        c.rect(x0, top, x1, 58, wall)
        c.tri((x0 - 2, top), (x1 + 2, top), ((x0 + x1) // 2, top - 12), I_SLATE)
        c.rect(x0 + 3, 48, x0 + 9, 58, I_WOOD)
        c.rect(x1 - 8, top + 6, x1 - 3, top + 12, I_GOLD)
        for y in range(top, 59, 5):
            c.line(x0, y, x1, y, I_STONE_D)


def icon_ruin(c: Canvas) -> None:
    # Two broken pillars, a fallen arch stone and rubble.
    c.rect(10, 22, 18, 58, I_STONE)
    c.rect(46, 30, 54, 58, I_STONE)
    c.rect(8, 18, 20, 22, I_STONE_D)
    c.rect(44, 26, 56, 30, I_STONE_D)
    c.tri((18, 24), (46, 32), (32, 14), I_STONE)
    c.rect(28, 12, 36, 18, I_STONE_D)
    c.disc(32, 58, 5, I_STONE_D)
    c.disc(20, 56, 3, I_STONE)
    c.disc(45, 57, 4, I_STONE_D)


def icon_player(c: Canvas) -> None:
    # Gold wayfinder diamond with a dark outline.
    c.tri((32, 6), (46, 32), (32, 20), I_GOLD)
    c.tri((32, 6), (18, 32), (32, 20), I_GOLD)
    c.tri((32, 58), (46, 32), (32, 44), I_GOLD)
    c.tri((32, 58), (18, 32), (32, 44), I_GOLD)
    c.rect(30, 28, 34, 36, I_BONE)


def build_icon_cell(col: int) -> Canvas:
    c = Canvas(CELL, CELL, MAGENTA)
    if col == 0:
        icon_tower(c)
    elif col == 1:
        icon_village(c)
    elif col == 2:
        icon_ruin(c)
    else:
        icon_player(c)
    return c


# ---------------------------------------------------------------------------
# Sheet assembly
# ---------------------------------------------------------------------------

def build_terrain_sheet() -> Canvas:
    sheet = Canvas(TERRAIN_COLS * CELL, TERRAIN_ROWS * CELL, GRASS)
    for row in range(TERRAIN_ROWS):
        for col in range(TERRAIN_COLS):
            cell = build_terrain_cell(col, row)
            for y in range(CELL):
                for x in range(CELL):
                    sheet.set(col * CELL + x, row * CELL + y, cell.px[y][x])
    return sheet


def build_icon_sheet() -> Canvas:
    sheet = Canvas(ICON_COLS * CELL, ICON_ROWS * CELL, MAGENTA)
    for col in range(ICON_COLS):
        cell = build_icon_cell(col)
        for y in range(CELL):
            for x in range(CELL):
                sheet.set(col * CELL + x, y, cell.px[y][x])
    return sheet


def main() -> None:
    ATLAS_DIR.mkdir(parents=True, exist_ok=True)
    terrain = build_terrain_sheet()
    icons = build_icon_sheet()
    terrain_path = ATLAS_DIR / "overworld_atlas.png"
    icons_path = ATLAS_DIR / "overworld_icons_atlas.png"
    write_rgb_png(terrain_path, terrain.w, terrain.h, terrain.to_list())
    write_rgb_png(icons_path, icons.w, icons.h, icons.to_list())
    print("wrote %s (%dx%d)" % (terrain_path, terrain.w, terrain.h))
    print("wrote %s (%dx%d)" % (icons_path, icons.w, icons.h))


if __name__ == "__main__":
    main()
