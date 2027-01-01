#!/usr/bin/env python3
"""Deterministic build-time generator for the Alderich Knight hero atlas.

Outputs:
  * src/generated/hero_atlas.h        256x256 4-bit indexed pixels + 16-colour
                                      15-bit BGR CLUT, ready for LoadImage()
  * assets/preview_hero_atlas.png     4x nearest-neighbour inspection preview

Only the Python standard library is used, so the generator runs on any host
with python3 (no Pillow, no numpy, no network access).

Atlas layout (256x256 = 8 columns x 4 rows of 32x64 frames):

    v =   0.. 63  row 0: Facing Away / North   (cols 0..7)
    v =  64..127  row 1: Facing Camera / South (cols 0..7)
    v = 128..191  row 2: Facing Right / East   (cols 0..7)
    v = 192..255  row 3: shared / directional extras

    cols 0..7 on rows 0..2:
        0 = Idle 0, 1 = Idle 1
        2..5 = four distinct stride frames of the walk/run cycle
        6 = Sword Slash windup, 7 = Sword Slash strike
    row 3:
        0 = Sword Slash follow-through (shared)
        1 = Shield Guard North, 2 = Shield Guard South, 3 = Shield Guard East
        4 = Dodge Roll tuck (shared), 5 = Dodge Roll tumble (shared)
        6 = Hurt stagger (shared), 7 = Dead / collapsed (shared)

West (Facing Left) is produced at draw time by swapping u0/u1 on the East row,
so it costs no atlas space.  Entry 0 of the CLUT is 0x0000 (transparent) and
every other entry is a non-zero 15-bit BGR value so no opaque pixel vanishes.
"""

from __future__ import annotations

import argparse
import hashlib
import math
import struct
import zlib
from pathlib import Path
from typing import Dict, List, Sequence, Tuple

ROOT = Path(__file__).resolve().parent.parent
ATLAS_W = 256
ATLAS_H = 256
FRAME_W = 32
FRAME_H = 64
COLS = ATLAS_W // FRAME_W
ROWS = ATLAS_H // FRAME_H

ROW_NORTH = 0
ROW_SOUTH = 1
ROW_EAST = 2
ROW_EXTRA = 3

COL_IDLE0 = 0
COL_IDLE1 = 1
COL_WALK0 = 2
COL_SLASH0 = 6
COL_SLASH1 = 7
COL_SLASH2 = 0
COL_GUARD_NORTH = 1
COL_GUARD_SOUTH = 2
COL_GUARD_EAST = 3
COL_ROLL0 = 4
COL_ROLL1 = 5
COL_HURT = 6
COL_DEAD = 7

# 16-colour gothic palette, (r5, g5, b5).  Index 0 is transparent black.
PALETTE: Tuple[Tuple[int, int, int], ...] = (
    (0, 0, 0),       # 0  transparent
    (2, 2, 4),       # 1  ink outline
    (6, 7, 11),      # 2  void steel (deepest plate shadow)
    (11, 12, 17),    # 3  dark iron
    (16, 18, 24),    # 4  mid iron
    (22, 24, 30),    # 5  lit iron
    (29, 30, 31),    # 6  silver edge highlight
    (27, 21, 11),    # 7  tarnished gold trim
    (9, 2, 4),       # 8  crimson abyss (deep cloak fold)
    (15, 3, 6),      # 9  crimson shadow
    (22, 5, 9),      # 10 crimson cloth
    (29, 10, 13),    # 11 crimson highlight
    (9, 6, 5),       # 12 dark leather
    (16, 11, 8),     # 13 worn leather
    (24, 21, 19),    # 14 pale bone
    (23, 28, 31),    # 15 cold silver-blue glint
)

P_CLEAR = 0
P_INK = 1
P_STEEL_VOID = 2
P_STEEL_DARK = 3
P_STEEL_MID = 4
P_STEEL_LIT = 5
P_SILVER = 6
P_GOLD = 7
P_CRIMSON_VOID = 8
P_CRIMSON_DARK = 9
P_CRIMSON = 10
P_CRIMSON_LIT = 11
P_LEATHER_DARK = 12
P_LEATHER = 13
P_BONE = 14
P_GLINT = 15

Point = Tuple[float, float]


def clut_word(rgb5: Tuple[int, int, int]) -> int:
    """Pack 5-bit RGB into the PS1's 15-bit BGR CLUT format."""
    r, g, b = rgb5
    return r | (g << 5) | (b << 10)


class Canvas:
    """Tiny deterministic integer pixel-art rasteriser for one 32x64 frame."""

    def __init__(self) -> None:
        self.pixels = [P_CLEAR] * (FRAME_W * FRAME_H)

    def px(self, x: float, y: float, colour: int) -> None:
        ix, iy = int(round(x)), int(round(y))
        if 1 <= ix < FRAME_W - 1 and 0 <= iy < FRAME_H and colour != P_CLEAR:
            self.pixels[iy * FRAME_W + ix] = colour

    def rect(self, x0: int, y0: int, x1: int, y1: int, colour: int) -> None:
        for y in range(int(y0), int(y1) + 1):
            for x in range(int(x0), int(x1) + 1):
                self.px(x, y, colour)

    def line(
        self, x0: float, y0: float, x1: float, y1: float,
        colour: int, thick: int = 1
    ) -> None:
        ix0, iy0 = int(round(x0)), int(round(y0))
        ix1, iy1 = int(round(x1)), int(round(y1))
        dx = abs(ix1 - ix0)
        dy = abs(iy1 - iy0)
        sx = 1 if ix0 < ix1 else -1
        sy = 1 if iy0 < iy1 else -1
        err = dx - dy
        half = thick // 2
        while True:
            if thick == 1:
                self.px(ix0, iy0, colour)
            else:
                self.rect(ix0 - half, iy0 - half, ix0 - half + thick - 1,
                          iy0 - half + thick - 1, colour)
            if ix0 == ix1 and iy0 == iy1:
                break
            e2 = 2 * err
            if e2 > -dy:
                err -= dy
                ix0 += sx
            if e2 < dx:
                err += dx
                iy0 += sy

    def poly(self, points: Sequence[Point], colour: int) -> None:
        """Scanline-fill a closed polygon with deterministic half-pixel sampling."""
        if len(points) < 3:
            return
        min_y = min(p[1] for p in points)
        max_y = max(p[1] for p in points)
        for y in range(int(math.floor(min_y)), int(math.ceil(max_y))):
            sample_y = y + 0.5
            crossings: List[float] = []
            for i in range(len(points)):
                x0, y0 = points[i]
                x1, y1 = points[(i + 1) % len(points)]
                if (y0 <= sample_y < y1) or (y1 <= sample_y < y0):
                    crossings.append(x0 + (sample_y - y0) * (x1 - x0) / (y1 - y0))
            crossings.sort()
            for i in range(0, len(crossings) - 1, 2):
                left = int(math.ceil(crossings[i] - 0.5))
                right = int(math.floor(crossings[i + 1] - 0.5))
                for x in range(left, right + 1):
                    self.px(x, y, colour)

    def outline(self, colour: int = P_INK) -> None:
        """One-pixel 4-connected ink silhouette, essential for SotN readability."""
        original = list(self.pixels)
        for y in range(FRAME_H):
            for x in range(1, FRAME_W - 1):
                if original[y * FRAME_W + x] != P_CLEAR:
                    continue
                if ((original[y * FRAME_W + x - 1] != P_CLEAR) or
                        (original[y * FRAME_W + x + 1] != P_CLEAR) or
                        (y > 0 and original[(y - 1) * FRAME_W + x] != P_CLEAR) or
                        (y + 1 < FRAME_H and original[(y + 1) * FRAME_W + x] != P_CLEAR)):
                    self.pixels[y * FRAME_W + x] = colour


# ---------------------------------------------------------------------------
# Reusable knight parts (all coordinates kept inside x = 2..29)
# ---------------------------------------------------------------------------

def draw_boot(
    c: Canvas, foot_x: float, foot_y: float, dark: int, light: int,
    width: int = 5, height: int = 6
) -> None:
    """Sabatons sit flush on the ground line (foot_y is the bottom pixel)."""
    x, y = int(round(foot_x)), int(round(foot_y))
    c.poly([
        (x - width // 2 + 1, y - height),
        (x + width // 2 - 1, y - height),
        (x + width // 2 + 1, y - 2),
        (x + width // 2 + 2, y),
        (x - width // 2 - 1, y),
        (x - width // 2, y - 2),
    ], dark)
    c.line(x - width // 2 + 1, y - height, x + width // 2 - 1, y - height, light)
    c.line(x - width // 2 - 1, y, x + width // 2 + 1, y, P_LEATHER_DARK)
    c.px(x - width // 2 + 1, y - 3, P_GOLD)


def draw_leg(
    c: Canvas, hip_x: float, hip_y: float, foot_x: float, foot_y: float,
    back: bool = False
) -> None:
    """Tapered greave from hip to boot, with knee cop and a silver shin edge."""
    base = P_STEEL_VOID if back else P_STEEL_DARK
    mid = P_STEEL_DARK if back else P_STEEL_MID
    lit = P_STEEL_MID if back else P_STEEL_LIT
    knee_x = hip_x + (foot_x - hip_x) * 0.52
    knee_y = hip_y + (foot_y - hip_y) * 0.50
    c.poly([
        (hip_x - 3, hip_y), (hip_x + 3, hip_y),
        (knee_x + 3, knee_y), (foot_x + 2, foot_y - 5),
        (foot_x - 2, foot_y - 5), (knee_x - 3, knee_y),
    ], base)
    c.poly([
        (hip_x - 2, hip_y + 1), (hip_x + 2, hip_y + 1),
        (knee_x + 2, knee_y), (foot_x + 1, foot_y - 6),
        (foot_x - 1, foot_y - 6), (knee_x - 2, knee_y),
    ], mid)
    c.line(hip_x - 2, hip_y + 2, knee_x - 2, knee_y - 1, lit)
    c.line(knee_x - 2, knee_y + 2, foot_x - 1, foot_y - 6, lit)
    c.rect(int(knee_x - 2), int(knee_y - 2), int(knee_x + 2), int(knee_y + 1), lit)
    c.px(int(knee_x - 1), int(knee_y - 1), P_SILVER)
    draw_boot(c, foot_x, foot_y, P_LEATHER_DARK if back else P_LEATHER, lit)


def draw_sword(
    c: Canvas, hand_x: float, hand_y: float, angle: float, length: float = 24,
    show_blade: bool = True
) -> None:
    """Longsword: 0 deg = straight up, positive deg rotates clockwise (+X)."""
    a = math.radians(angle)
    dx, dy = math.sin(a), -math.cos(a)          # along the blade
    px, py = math.cos(a), math.sin(a)           # across the blade
    hx, hy = hand_x, hand_y

    c.line(hx - dx * 2, hy - dy * 2, hx - dx * 7, hy - dy * 7, P_LEATHER, 2)
    c.px(hx - dx * 7, hy - dy * 7, P_GOLD)
    if not show_blade:
        return

    c.line(hx - px * 5 - dx * 2, hy - py * 5 - dy * 2,
           hx + px * 5 - dx * 2, hy + py * 5 - dy * 2, P_GOLD, 2)
    c.px(hx - px * 5 - dx * 2, hy - py * 5 - dy * 2, P_SILVER)
    c.px(hx + px * 5 - dx * 2, hy + py * 5 - dy * 2, P_SILVER)

    bx, by = hx + dx * 3, hy + dy * 3
    tx, ty = hx + dx * length, hy + dy * length
    c.poly([
        (bx - px * 1.5, by - py * 1.5), (bx + px * 1.5, by + py * 1.5),
        (tx + dx * 2, ty + dy * 2), (tx - dx * 2, ty - dy * 2),
    ], P_STEEL_LIT)
    c.line(bx - px * 1.5, by - py * 1.5, tx - dx * 2, ty - dy * 2, P_SILVER)
    c.line(bx, by, tx - dx * 3, ty - dy * 3, P_STEEL_MID)
    c.line(bx + px, by + py, tx - dx * 4, ty - dy * 4, P_GLINT)
    c.px(tx - dx * 2, ty - dy * 2, P_SILVER)


def draw_shield(
    c: Canvas, cx: float, cy: float, width: int = 9, height: int = 15,
    edge_on: bool = False, raised: bool = False
) -> None:
    """Heater shield: pointed kite with silver rim, crimson field and gold boss."""
    x, y = int(round(cx)), int(round(cy))
    hw = width // 2
    hh = height // 2
    if edge_on:
        c.poly([
            (x - 2, y - hh), (x + 1, y - hh),
            (x + 2, y - 2), (x, y + hh), (x - 2, y - 2),
        ], P_STEEL_DARK)
        c.line(x - 2, y - hh, x - 2, y - 2, P_STEEL_LIT)
        c.line(x - 2, y - 2, x, y + hh, P_SILVER)
        return

    outline = [
        (x - hw, y - hh), (x + hw, y - hh),
        (x + hw, y - 1), (x, y + hh), (x - hw, y - 1),
    ]
    c.poly(outline, P_SILVER)
    c.poly([
        (x - hw + 1, y - hh + 1), (x + hw - 1, y - hh + 1),
        (x + hw - 1, y - 2), (x, y + hh - 2), (x - hw + 1, y - 2),
    ], P_STEEL_DARK)
    c.poly([
        (x - hw + 2, y - hh + 2), (x + hw - 2, y - hh + 2),
        (x + hw - 2, y - 3), (x, y + hh - 4), (x - hw + 2, y - 3),
    ], P_CRIMSON_VOID if not raised else P_CRIMSON_DARK)
    c.line(x - hw + 2, y - hh + 2, x + hw - 2, y - hh + 2, P_STEEL_LIT)
    c.px(x - hw + 1, y - hh + 1, P_SILVER)
    c.px(x + hw - 1, y - hh + 1, P_SILVER)
    c.line(x - hw + 3, y - 2, x, y + hh - 6, P_STEEL_LIT)
    c.line(x + hw - 3, y - 2, x, y + hh - 6, P_STEEL_MID)
    c.rect(x - 1, y - 2, x + 1, y, P_GOLD)
    c.px(x - 1, y - 2, P_SILVER)


def draw_helm(
    c: Canvas, cx: float, top_y: float, direction: int, tilt: int = 0
) -> None:
    """Great-helm with brow, neck guard, T-visor and a crimson crest."""
    x = int(round(cx + tilt))
    y = int(round(top_y))
    if direction == ROW_SOUTH:
        c.poly([(x - 1, y - 3), (x + 1, y - 3), (x + 2, y + 3), (x - 2, y + 3)],
               P_CRIMSON)
        c.line(x - 1, y - 2, x - 1, y + 2, P_CRIMSON_LIT)
        c.poly([
            (x - 3, y + 3), (x - 5, y + 6), (x - 5, y + 14),
            (x - 4, y + 17), (x + 4, y + 17), (x + 5, y + 14),
            (x + 5, y + 6), (x + 3, y + 3), (x, y + 1),
        ], P_STEEL_MID)
        c.poly([
            (x - 3, y + 4), (x - 4, y + 7), (x - 4, y + 14),
            (x - 1, y + 14), (x - 1, y + 3),
        ], P_STEEL_LIT)
        c.line(x - 3, y + 3, x, y + 1, P_SILVER)
        c.line(x - 4, y + 7, x - 4, y + 13, P_SILVER)
        c.rect(x - 4, y + 9, x + 4, y + 11, P_INK)
        c.rect(x - 1, y + 8, x + 1, y + 14, P_STEEL_DARK)
        c.line(x - 1, y + 8, x - 1, y + 13, P_STEEL_LIT)
        c.px(x - 2, y + 10, P_GLINT)
        c.px(x + 2, y + 10, P_GLINT)
        c.rect(x - 4, y + 15, x + 4, y + 16, P_STEEL_DARK)
        c.line(x - 3, y + 15, x + 3, y + 15, P_GOLD)
    elif direction == ROW_NORTH:
        c.poly([(x - 1, y - 3), (x + 1, y - 3), (x + 2, y + 8), (x - 2, y + 8)],
               P_CRIMSON_DARK)
        c.line(x - 1, y - 2, x - 1, y + 7, P_CRIMSON_LIT)
        c.poly([
            (x - 3, y + 3), (x - 5, y + 6), (x - 5, y + 15),
            (x - 4, y + 17), (x + 4, y + 17), (x + 5, y + 15),
            (x + 5, y + 6), (x + 3, y + 3), (x, y + 1),
        ], P_STEEL_DARK)
        c.poly([
            (x - 3, y + 4), (x - 1, y + 3), (x - 1, y + 16), (x - 4, y + 15),
        ], P_STEEL_MID)
        c.line(x - 1, y + 3, x - 1, y + 15, P_STEEL_LIT)
        c.line(x - 4, y + 7, x - 4, y + 13, P_SILVER)
        c.rect(x - 4, y + 15, x + 4, y + 16, P_STEEL_VOID)
    else:
        c.poly([(x - 4, y + 1), (x - 2, y - 3), (x + 1, y - 2),
                (x - 1, y + 4), (x - 5, y + 7)], P_CRIMSON_DARK)
        c.line(x - 3, y - 1, x - 4, y + 4, P_CRIMSON_LIT)
        c.poly([
            (x - 3, y + 3), (x + 2, y + 3), (x + 4, y + 6),
            (x + 6, y + 10), (x + 5, y + 13), (x + 3, y + 16),
            (x - 3, y + 17), (x - 5, y + 13), (x - 5, y + 6),
        ], P_STEEL_MID)
        c.poly([
            (x - 3, y + 4), (x + 1, y + 4), (x + 2, y + 7),
            (x + 2, y + 15), (x - 3, y + 16), (x - 4, y + 7),
        ], P_STEEL_LIT)
        c.line(x - 3, y + 4, x + 2, y + 4, P_SILVER)
        c.rect(x + 1, y + 9, x + 5, y + 11, P_INK)
        c.px(x + 4, y + 10, P_GLINT)
        c.line(x - 4, y + 15, x + 3, y + 15, P_GOLD)


def draw_cape(
    c: Canvas, direction: int, sway: float, lift: float, hem_y: int
) -> None:
    """Tattered crimson cloak; sway and lift give the stride its cape flow."""
    s = int(round(sway))
    h = int(round(hem_y - lift))
    if direction == ROW_NORTH:
        # Full ragged cloak, drawn OVER the back plate so crimson dominates.
        c.poly([
            (10, 24), (22, 24), (24 + s, 34), (24 + s, h - 6),
            (21 + s, h), (18 + s, h - 3), (16 + s, h + 1),
            (13 + s, h - 4), (10 + s, h), (8 + s, h - 7), (8 + s, 34),
        ], P_CRIMSON_DARK)
        c.poly([
            (11, 25), (16, 25), (16 + s, h - 2), (13 + s, h - 6),
            (10 + s, h - 1), (9 + s, 34),
        ], P_CRIMSON)
        c.poly([
            (18, 25), (21, 25), (22 + s, h - 5), (19 + s, h - 7),
        ], P_CRIMSON_VOID)
        c.line(11, 25, 9 + s, h - 7, P_CRIMSON_LIT)
        c.line(16, 26, 16 + s, h - 6, P_CRIMSON_LIT)
        c.px(14 + s, h - 9, P_CRIMSON_LIT)
        c.line(10 + s, h - 4, 11 + s, h - 9, P_CRIMSON_VOID)
        c.line(19 + s, h - 5, 20 + s, h - 10, P_CRIMSON_VOID)
    elif direction == ROW_SOUTH:
        c.poly([
            (10, 23), (12, 23), (11 + s, h - 3), (9 + s, h + 1),
            (7 + s, h - 5), (8, 30),
        ], P_CRIMSON_DARK)
        c.poly([
            (20, 23), (22, 23), (24 + s, h - 5), (23 + s, h + 1),
            (21 + s, h - 3), (20, 30),
        ], P_CRIMSON_DARK)
        c.line(9, 25, 8 + s, h - 5, P_CRIMSON_LIT)
        c.line(22, 25, 23 + s, h - 5, P_CRIMSON)
        c.px(9 + s, h + 1, P_CRIMSON)
        c.px(23 + s, h + 1, P_CRIMSON)
    else:
        # East profile: long cloak streaming behind the knight to the left.
        c.poly([
            (13, 23), (19, 23), (17 + s, 32), (11 + s, h - 4),
            (7 + s, h + 1), (5 + s, h - 4), (3 + s, h - 1),
            (4 + s, h - 8), (7 + s, 33),
        ], P_CRIMSON_DARK)
        c.poly([
            (7, 27), (14, 24), (13 + s, 36), (9 + s, h - 3),
            (6 + s, h - 7), (5 + s, 33),
        ], P_CRIMSON)
        c.line(12, 23, 7 + s, h - 5, P_CRIMSON_LIT)
        c.line(15, 25, 10 + s, h - 7, P_CRIMSON)
        c.line(4 + s, h - 7, 6 + s, h - 1, P_CRIMSON_VOID)


def draw_pauldrons(c: Canvas, cx: int, top_y: int, direction: int, lean: int) -> None:
    x = cx + lean
    y = top_y
    if direction == ROW_EAST:
        c.poly([(x - 6, y - 1), (x + 3, y - 1), (x + 4, y + 5),
                (x - 6, y + 6)], P_STEEL_MID)
        c.line(x - 5, y, x + 2, y, P_SILVER)
        c.line(x - 6, y + 4, x + 3, y + 3, P_STEEL_DARK)
    else:
        for side in (-1, 1):
            px = x + side * 8
            c.poly([
                (px - 3, y + 1), (px + 3, y + 1), (px + 4, y + 6),
                (px + 3, y + 9), (px - 3, y + 9), (px - 4, y + 6),
            ], P_STEEL_MID)
            c.poly([
                (px - 2, y + 2), (px + 2, y + 2), (px + 2, y + 5),
                (px - 2, y + 5),
            ], P_STEEL_LIT)
            c.line(px - 3, y + 2, px + 2, y + 2, P_SILVER)
            c.line(px - 4, y + 7, px + 4, y + 7, P_STEEL_DARK)
            c.px(px + side * 2, y + 8, P_GOLD)


def draw_torso(
    c: Canvas, cx: int, top_y: int, direction: int, lean: int = 0,
    pauldrons: bool = True
) -> None:
    """Gothic cuirass, gold belt and flared tassets."""
    x = cx + lean
    y = top_y
    if direction == ROW_EAST:
        c.poly([
            (x - 4, y), (x + 5, y), (x + 6, y + 10),
            (x + 4, y + 21), (x - 4, y + 21), (x - 5, y + 9),
        ], P_STEEL_DARK)
        c.poly([
            (x - 2, y + 1), (x + 4, y + 2), (x + 5, y + 10),
            (x + 2, y + 17), (x - 2, y + 17),
        ], P_STEEL_MID)
        c.line(x + 4, y + 3, x + 5, y + 10, P_SILVER)
        c.rect(x - 4, y + 19, x + 4, y + 21, P_GOLD)
        c.poly([(x - 5, y + 21), (x + 4, y + 21), (x + 3, y + 26),
                (x - 4, y + 26)], P_STEEL_DARK)
        c.line(x - 4, y + 21, x + 3, y + 21, P_STEEL_LIT)
    else:
        c.poly([
            (x - 7, y), (x + 7, y), (x + 6, y + 10),
            (x + 5, y + 21), (x - 5, y + 21), (x - 6, y + 10),
        ], P_STEEL_DARK)
        c.poly([
            (x - 5, y + 1), (x + 5, y + 1), (x + 4, y + 10),
            (x + 3, y + 18), (x - 3, y + 18), (x - 4, y + 10),
        ], P_STEEL_MID)
        if direction == ROW_SOUTH:
            c.poly([
                (x - 5, y + 2), (x - 1, y + 2), (x - 1, y + 17),
                (x - 3, y + 17), (x - 5, y + 10),
            ], P_STEEL_LIT)
            c.line(x - 5, y + 2, x - 1, y + 2, P_SILVER)
            c.line(x, y + 3, x, y + 17, P_STEEL_LIT)
            c.px(x - 3, y + 6, P_SILVER)
            c.px(x + 3, y + 6, P_SILVER)
        else:
            c.line(x, y + 2, x, y + 17, P_STEEL_LIT)
        c.rect(x - 5, y + 18, x + 5, y + 20, P_GOLD)
        c.px(x, y + 19, P_SILVER)
        c.poly([(x - 6, y + 20), (x - 1, y + 20), (x - 2, y + 26),
                (x - 5, y + 25)], P_STEEL_DARK)
        c.poly([(x + 1, y + 20), (x + 6, y + 20), (x + 5, y + 25),
                (x + 2, y + 26)], P_STEEL_MID)
        c.line(x - 6, y + 20, x - 2, y + 20, P_STEEL_LIT)
        c.line(x + 2, y + 20, x + 6, y + 20, P_STEEL_LIT)

    if pauldrons:
        draw_pauldrons(c, cx, top_y, direction, lean)


def draw_arm(
    c: Canvas, x0: float, y0: float, x1: float, y1: float, back: bool = False
) -> None:
    c.line(x0, y0, x1, y1, P_STEEL_VOID if back else P_STEEL_DARK, 4)
    c.line(x0 - 1, y0, x1 - 1, y1, P_STEEL_DARK if back else P_STEEL_MID, 2)
    c.px(int(x1), int(y1), P_LEATHER if back else P_STEEL_LIT)


def draw_slash_glint(c: Canvas, direction: int, bob: int) -> None:
    """A few crisp cold-silver pixels selling the sword arc on the strike frame."""
    y = 28 + bob
    if direction == ROW_NORTH:
        c.line(22, y - 7, 28, y + 3, P_GLINT)
        c.line(23, y - 9, 28, y - 1, P_SILVER)
    elif direction == ROW_SOUTH:
        c.line(6, y - 5, 27, y + 4, P_GLINT)
        c.line(10, y - 9, 28, y, P_SILVER)
    else:
        c.line(17, y - 11, 29, y + 1, P_GLINT)
        c.line(20, y - 13, 29, y - 4, P_SILVER)


# ---------------------------------------------------------------------------
# Pose table
# ---------------------------------------------------------------------------

def pose(name: str) -> Dict[str, float]:
    """Generic pose parameters shared by all three base directions."""
    table: Dict[str, Dict[str, float]] = {
        "idle0":   dict(bob=0, lean=0, spread=3, stride=0, cape=0, lift=0,
                        sword=-10, sword_len=24, hand_dy=0, guard=0,
                        crouch=0, head_tilt=0),
        "idle1":   dict(bob=1, lean=0, spread=3, stride=0, cape=1, lift=0,
                        sword=-6, sword_len=24, hand_dy=0, guard=0,
                        crouch=0, head_tilt=0),
        "walk0":   dict(bob=1, lean=1, spread=5, stride=2, cape=-2, lift=1,
                        sword=-14, sword_len=24, hand_dy=0, guard=0,
                        crouch=1, head_tilt=0),
        "walk1":   dict(bob=0, lean=0, spread=2, stride=1, cape=0, lift=0,
                        sword=-8, sword_len=24, hand_dy=0, guard=0,
                        crouch=0, head_tilt=0),
        "walk2":   dict(bob=1, lean=1, spread=5, stride=-2, cape=2, lift=1,
                        sword=-16, sword_len=24, hand_dy=0, guard=0,
                        crouch=1, head_tilt=0),
        "walk3":   dict(bob=0, lean=0, spread=2, stride=-1, cape=1, lift=0,
                        sword=-8, sword_len=24, hand_dy=0, guard=0,
                        crouch=0, head_tilt=0),
        "slash0":  dict(bob=0, lean=-1, spread=4, stride=0, cape=-2, lift=2,
                        sword=-55, sword_len=19, hand_dy=-9, guard=0,
                        crouch=0, head_tilt=-1),
        "slash1":  dict(bob=1, lean=2, spread=5, stride=1, cape=3, lift=3,
                        sword=58, sword_len=22, hand_dy=-1, guard=0,
                        crouch=1, head_tilt=1),
        "slash2":  dict(bob=0, lean=1, spread=3, stride=1, cape=1, lift=1,
                        sword=25, sword_len=22, hand_dy=1, guard=0,
                        crouch=0, head_tilt=0),
        "guard":   dict(bob=2, lean=-1, spread=4, stride=0, cape=-1, lift=0,
                        sword=-28, sword_len=21, hand_dy=2, guard=1,
                        crouch=2, head_tilt=0),
        "hurt":    dict(bob=1, lean=-2, spread=5, stride=-1, cape=-2, lift=1,
                        sword=120, sword_len=16, hand_dy=3, guard=0,
                        crouch=1, head_tilt=-1),
    }
    return dict(table[name])


def render_knight(direction: int, name: str) -> Canvas:
    """Draw one complete 32x64 frame for a direction and animation name."""
    c = Canvas()
    if name == "dead":
        draw_dead_knight(c, direction)
        c.outline()
        return c
    if name in ("roll0", "roll1"):
        draw_roll_knight(c, name == "roll1")
        c.outline()
        return c

    p = pose(name)
    bob = int(p["bob"])
    lean = int(p["lean"])
    spread = p["spread"]
    stride = p["stride"]
    cape = p["cape"]
    lift = p["lift"]
    crouch = int(p["crouch"])
    raised = bool(p["guard"])
    sword_len = p["sword_len"]

    top_y = 22 + bob + crouch
    hem_y = 56 - bob + (1 if crouch else 0)

    # Cape behind the knight for front and profile views.
    if direction != ROW_NORTH:
        draw_cape(c, direction, cape, lift, hem_y)

    if direction == ROW_SOUTH:
        lf_x = 16 - spread - stride * 0.4
        rf_x = 16 + spread + stride * 0.4
        lf_y = 62 - (3 if stride > 0 else 0)
        rf_y = 62 - (3 if stride < 0 else 0)
        draw_leg(c, 13 + lean, top_y + 23, lf_x, lf_y, back=True)
        draw_leg(c, 19 + lean, top_y + 23, rf_x, rf_y, back=False)
        draw_torso(c, 16, top_y, ROW_SOUTH, lean)
        draw_helm(c, 16, top_y - 15, ROW_SOUTH, int(p["head_tilt"]))

        hand_s = (9 + lean, top_y + 17 + p["hand_dy"])
        hand_sh = (23 + lean, top_y + 17)
        draw_arm(c, 9 + lean, top_y + 5, hand_s[0], hand_s[1])
        draw_arm(c, 23 + lean, top_y + 5, hand_sh[0], hand_sh[1])
        if raised:
            draw_shield(c, 16 + lean, top_y + 11, 11, 17, raised=True)
        else:
            draw_shield(c, hand_sh[0] + 1, hand_sh[1] + 2, 9, 15)
        draw_sword(c, hand_s[0], hand_s[1], p["sword"] - 8, sword_len)
        c.rect(int(hand_s[0] - 1), int(hand_s[1] - 1),
               int(hand_s[0] + 1), int(hand_s[1] + 1), P_LEATHER)
        if name == "slash1":
            draw_slash_glint(c, ROW_SOUTH, bob)

    elif direction == ROW_NORTH:
        lf_x = 16 - spread - stride * 0.4
        rf_x = 16 + spread + stride * 0.4
        lf_y = 62 - (3 if stride > 0 else 0)
        rf_y = 62 - (3 if stride < 0 else 0)
        draw_leg(c, 13, top_y + 27, lf_x, lf_y, back=True)
        draw_leg(c, 19, top_y + 27, rf_x, rf_y, back=False)
        draw_torso(c, 16, top_y, ROW_NORTH, lean, pauldrons=False)
        # Over the back plate: the tattered cloak is the silhouette of the
        # "away" view, with pauldrons and helm peeking over its collar.
        draw_cape(c, ROW_NORTH, cape, lift, hem_y)
        draw_pauldrons(c, 16, top_y, ROW_NORTH, lean)
        draw_helm(c, 16, top_y - 15, ROW_NORTH, int(p["head_tilt"]))

        hand_s = (23 + lean, top_y + 17 + p["hand_dy"])
        hand_sh = (9 + lean, top_y + 17)
        draw_arm(c, 23 + lean, top_y + 5, hand_s[0], hand_s[1])
        draw_arm(c, 9 + lean, top_y + 5, hand_sh[0], hand_sh[1], back=True)
        draw_shield(c, hand_sh[0] - 1, hand_sh[1] + 2, 7, 13, edge_on=True)
        draw_sword(c, hand_s[0], hand_s[1], -p["sword"] + 35, sword_len)
        c.rect(int(hand_s[0] - 1), int(hand_s[1] - 1),
               int(hand_s[0] + 1), int(hand_s[1] + 1), P_LEATHER)
        if name == "slash1":
            draw_slash_glint(c, ROW_NORTH, bob)

    else:  # ROW_EAST
        front_x = 18 + spread + stride
        back_x = 14 - spread + stride * 0.3
        back_y = 62 - (3 if stride > 0 else 0)
        draw_leg(c, 14 + lean, top_y + 23, back_x, back_y, back=True)
        draw_leg(c, 18 + lean, top_y + 23, front_x, 62, back=False)
        draw_torso(c, 16, top_y, ROW_EAST, lean)
        draw_helm(c, 17, top_y - 15, ROW_EAST, int(p["head_tilt"]))

        hand_s = (20 + lean, top_y + 16 + p["hand_dy"])
        hand_sh = (12 + lean, top_y + 16)
        draw_arm(c, 17 + lean, top_y + 5, hand_s[0], hand_s[1])
        draw_arm(c, 12 + lean, top_y + 5, hand_sh[0], hand_sh[1], back=True)
        if raised:
            draw_shield(c, 21 + lean, top_y + 10, 9, 15, raised=True)
        else:
            draw_shield(c, hand_sh[0] + 3, hand_sh[1] + 2, 8, 14)
        draw_sword(c, hand_s[0], hand_s[1], p["sword"] + 24, sword_len)
        c.rect(int(hand_s[0]), int(hand_s[1] - 1),
               int(hand_s[0] + 2), int(hand_s[1] + 1), P_LEATHER)
        if name == "slash1":
            draw_slash_glint(c, ROW_EAST, bob)

    c.outline()
    return c


def draw_roll_knight(c: Canvas, tumble: bool) -> None:
    """Two-frame dodge roll: low tuck then compact armoured somersault."""
    draw_cape(c, ROW_EAST, -2 if not tumble else 1, 4, 55)
    if not tumble:
        c.poly([(9, 38), (21, 36), (24, 51), (19, 58),
                (9, 58), (7, 50)], P_STEEL_DARK)
        c.poly([(11, 39), (19, 38), (22, 50), (18, 54),
                (10, 54), (9, 49)], P_STEEL_MID)
        c.line(11, 40, 19, 39, P_SILVER)
        draw_helm(c, 20, 34, ROW_EAST, 1)
        draw_boot(c, 11, 62, P_LEATHER, P_STEEL_LIT)
        draw_boot(c, 21, 62, P_LEATHER_DARK, P_STEEL_MID)
        draw_shield(c, 9, 48, 8, 12, edge_on=True)
        draw_sword(c, 23, 50, -55, 16)
    else:
        c.poly([(8, 42), (15, 37), (23, 41), (25, 50),
                (20, 57), (11, 57), (7, 50)], P_STEEL_DARK)
        c.poly([(10, 42), (16, 39), (22, 43), (21, 51),
                (15, 54), (10, 49)], P_STEEL_MID)
        c.line(10, 42, 16, 39, P_SILVER)
        c.line(15, 54, 21, 51, P_STEEL_LIT)
        draw_helm(c, 16, 41, ROW_EAST, 2)
        draw_boot(c, 12, 61, P_LEATHER, P_STEEL_LIT)
        draw_boot(c, 21, 61, P_LEATHER_DARK, P_STEEL_MID)
        draw_sword(c, 21, 53, -110, 15)


def draw_dead_knight(c: Canvas, direction: int) -> None:
    """Collapsed knight: cloak pooled around a low, broken silhouette."""
    c.poly([(5, 56), (10, 50), (21, 50), (27, 56),
            (26, 61), (6, 61)], P_CRIMSON_DARK)
    c.poly([(7, 55), (12, 51), (20, 52), (24, 57),
            (18, 60), (8, 59)], P_CRIMSON)
    c.line(8, 55, 13, 52, P_CRIMSON_LIT)
    c.poly([(11, 51), (19, 49), (23, 54), (19, 58),
            (11, 57)], P_STEEL_DARK)
    c.poly([(13, 52), (18, 51), (20, 54), (17, 56),
            (12, 55)], P_STEEL_MID)
    c.line(13, 52, 18, 51, P_SILVER)
    if direction == ROW_SOUTH:
        draw_helm(c, 22, 48, ROW_EAST, 0)
    elif direction == ROW_NORTH:
        draw_helm(c, 9, 48, ROW_NORTH, 0)
    else:
        draw_helm(c, 23, 49, ROW_EAST, 0)
    draw_boot(c, 8, 62, P_LEATHER_DARK, P_STEEL_MID)
    draw_boot(c, 16, 62, P_LEATHER, P_STEEL_LIT)
    c.line(24, 59, 29, 61, P_STEEL_LIT)
    c.line(24, 58, 28, 60, P_GOLD)


# ---------------------------------------------------------------------------
# Atlas assembly
# ---------------------------------------------------------------------------

def build_atlas() -> List[int]:
    """Return 65536 palette indices in row-major 256x256 order."""
    atlas = [P_CLEAR] * (ATLAS_W * ATLAS_H)
    base_anim = ("idle0", "idle1", "walk0", "walk1", "walk2", "walk3",
                 "slash0", "slash1")
    cells: Dict[Tuple[int, int], Tuple[int, str]] = {}
    for row, direction in ((ROW_NORTH, ROW_NORTH),
                           (ROW_SOUTH, ROW_SOUTH),
                           (ROW_EAST, ROW_EAST)):
        for col, anim in enumerate(base_anim):
            cells[(row, col)] = (direction, anim)
    cells[(ROW_EXTRA, COL_SLASH2)] = (ROW_EAST, "slash2")
    cells[(ROW_EXTRA, COL_GUARD_NORTH)] = (ROW_NORTH, "guard")
    cells[(ROW_EXTRA, COL_GUARD_SOUTH)] = (ROW_SOUTH, "guard")
    cells[(ROW_EXTRA, COL_GUARD_EAST)] = (ROW_EAST, "guard")
    cells[(ROW_EXTRA, COL_ROLL0)] = (ROW_EAST, "roll0")
    cells[(ROW_EXTRA, COL_ROLL1)] = (ROW_EAST, "roll1")
    cells[(ROW_EXTRA, COL_HURT)] = (ROW_SOUTH, "hurt")
    cells[(ROW_EXTRA, COL_DEAD)] = (ROW_EAST, "dead")

    for (row, col), (direction, anim) in sorted(cells.items()):
        frame = render_knight(direction, anim)
        ox = col * FRAME_W
        oy = row * FRAME_H
        for y in range(FRAME_H):
            dst = (oy + y) * ATLAS_W + ox
            src = y * FRAME_W
            atlas[dst:dst + FRAME_W] = frame.pixels[src:src + FRAME_W]
    return atlas


def pack_4bit_words(atlas: Sequence[int]) -> List[int]:
    """Pack four horizontal 4-bit texels per 16-bit VRAM word.

    A 4-bit PS1 texture page is 64 words x 256 lines (256x256 texels), so the
    low nibble is the leftmost texel and the high nibble the fourth texel.
    """
    assert len(atlas) == ATLAS_W * ATLAS_H
    return [
        (atlas[y * ATLAS_W + x] |
         (atlas[y * ATLAS_W + x + 1] << 4) |
         (atlas[y * ATLAS_W + x + 2] << 8) |
         (atlas[y * ATLAS_W + x + 3] << 12))
        for y in range(ATLAS_H)
        for x in range(0, ATLAS_W, 4)
    ]


def write_header(path: Path, words: Sequence[int]) -> None:
    lines = [
        "/* Generated by tools/build_atlases.py.  Do not edit by hand. */",
        "#ifndef ALDERICH_HERO_ATLAS_H",
        "#define ALDERICH_HERO_ATLAS_H",
        "",
        "#include <stdint.h>",
        "",
        "/* 256x256 4-bit indexed hero atlas (8x4 cells of 32x64 pixels).",
        " * Packed four texels per 16-bit word, low nibble = leftmost texel, ready",
        " * for LoadImage() into a 64-word x 256-line VRAM rectangle (tp = 0).",
        " * CLUT index 0 is 0x0000 (transparent); all other entries are 15-bit BGR.",
        " */",
        "#define ALD_HERO_ATLAS_W 256",
        "#define ALD_HERO_ATLAS_H 256",
        "#define ALD_HERO_FRAME_W 32",
        "#define ALD_HERO_FRAME_H 64",
        "#define ALD_HERO_COLS 8",
        "#define ALD_HERO_ROWS 4",
        "#define ALD_HERO_WORDS 16384",
        "#define ALD_HERO_CLUT_COUNT 16",
        "",
        "#define ALD_HERO_VRAM_X 512",
        "#define ALD_HERO_VRAM_Y 0",
        "#define ALD_HERO_CLUT_X 512",
        "#define ALD_HERO_CLUT_Y 256",
        "",
        "#define ALD_HERO_DIR_NORTH 0",
        "#define ALD_HERO_DIR_SOUTH 1",
        "#define ALD_HERO_DIR_EAST 2",
        "#define ALD_HERO_ROW_EXTRA 3",
        "",
        "#define ALD_HERO_COL_IDLE0 0",
        "#define ALD_HERO_COL_IDLE1 1",
        "#define ALD_HERO_COL_WALK0 2",
        "#define ALD_HERO_COL_SLASH0 6",
        "#define ALD_HERO_COL_SLASH1 7",
        "#define ALD_HERO_COL_SLASH2 0",
        "#define ALD_HERO_COL_GUARD_NORTH 1",
        "#define ALD_HERO_COL_GUARD_SOUTH 2",
        "#define ALD_HERO_COL_GUARD_EAST 3",
        "#define ALD_HERO_COL_ROLL0 4",
        "#define ALD_HERO_COL_ROLL1 5",
        "#define ALD_HERO_COL_HURT 6",
        "#define ALD_HERO_COL_DEAD 7",
        "",
        "#define ALD_HERO_CELL_U(col) ((col) * ALD_HERO_FRAME_W)",
        "#define ALD_HERO_CELL_V(row) ((row) * ALD_HERO_FRAME_H)",
        "#define ALD_HERO_U1(col) (ALD_HERO_CELL_U(col) + ALD_HERO_FRAME_W - 1)",
        "#define ALD_HERO_V1(row) (ALD_HERO_CELL_V(row) + ALD_HERO_FRAME_H - 1)",
        "",
        "static const uint16_t ald_hero_clut[ALD_HERO_CLUT_COUNT] = {",
        "    " + ", ".join("0x%04x" % clut_word(rgb) for rgb in PALETTE),
        "};",
        "",
        "static const uint16_t ald_hero_atlas[ALD_HERO_WORDS] = {",
    ]
    for row in range(0, len(words), 16):
        lines.append("    " + ", ".join("0x%04x" % w for w in words[row:row + 16]) + ",")
    lines.extend(["};", "", "#endif /* ALDERICH_HERO_ATLAS_H */", ""])
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("\n".join(lines), encoding="ascii")


def png_chunk(tag: bytes, payload: bytes) -> bytes:
    return (struct.pack(">I", len(payload)) + tag + payload +
            struct.pack(">I", zlib.crc32(tag + payload) & 0xFFFFFFFF))


def write_preview(path: Path, atlas: Sequence[int], scale: int = 4) -> None:
    """Nearest-neighbour RGBA PNG with a dark gothic checker behind transparency."""
    w = ATLAS_W * scale
    h = ATLAS_H * scale
    rgb = [clut_word_to_rgb(clut_word(c)) for c in PALETTE]

    rows: List[bytes] = []
    for y in range(h):
        ay = y // scale
        row = bytearray([0])
        for x in range(w):
            ax = x // scale
            idx = atlas[ay * ATLAS_W + ax]
            if idx == P_CLEAR:
                checker = ((ax // 8) + (ay // 8)) & 1
                r, g, b = (2, 2, 4) if checker else (3, 4, 6)
            else:
                r, g, b = rgb[idx]
            # Subtle cell divider so the 32x64 frame grid is easy to inspect.
            if x % (FRAME_W * scale) == 0 or y % (FRAME_H * scale) == 0:
                r = min(31, r + 2)
                g = min(31, g + 2)
                b = min(31, b + 3)
            row.extend((r << 3, g << 3, b << 3, 255))
        rows.append(bytes(row))

    ihdr = struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0)
    png = (b"\x89PNG\r\n\x1a\n" +
           png_chunk(b"IHDR", ihdr) +
           png_chunk(b"IDAT", zlib.compress(b"".join(rows), 9)) +
           png_chunk(b"IEND", b""))
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(png)


def clut_word_to_rgb(word: int) -> Tuple[int, int, int]:
    return word & 31, (word >> 5) & 31, (word >> 10) & 31


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--header", type=Path,
                        default=ROOT / "src" / "generated" / "hero_atlas.h")
    parser.add_argument("--preview", type=Path,
                        default=ROOT / "assets" / "preview_hero_atlas.png")
    args = parser.parse_args()

    atlas = build_atlas()
    words = pack_4bit_words(atlas)
    write_header(args.header, words)
    write_preview(args.preview, atlas)
    digest = hashlib.sha256(struct.pack("<%dH" % len(words), *words)).hexdigest()
    print("hero atlas: %d texels, %d words, sha256=%s" % (len(atlas), len(words), digest))
    print("wrote %s and %s" % (args.header, args.preview))


if __name__ == "__main__":
    main()
