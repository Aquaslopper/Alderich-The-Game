#!/usr/bin/env python3
"""Build clean RGBA textures for the Alderich browser PS1 renderer.

- Extracts the EXACT 4-bit VRAM texels and 15-colour 15-bit BGR CLUTs from the
  repo's committed headers (src/generated/*_atlas.h) with alpha=0 on index 0
  (no checkerboard, no magenta).
- Creates authentic PS1 CLUT palette swaps for NPCs and new monster archetypes
  from monsters.json.
- Generates a 16-tile timber-and-slate Village Architecture Atlas (Step 3.1).
- Packs 6 custom poses of THE CROWNED LICH (Step 4.3) through the repo's own
  key_cell / content_box / place_frame / build_clut / quantize_page pipeline.
"""
from __future__ import annotations

import importlib.util
import json
import math
import random
import re
import struct
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
GEN = ROOT / "original-psx" / "src" / "generated"
OUT = ROOT / "src" / "assets" / "ps1"
OUT.mkdir(parents=True, exist_ok=True)

spec = importlib.util.spec_from_file_location("ba", ROOT / "original-psx" / "tools" / "build_atlases.py")
ba = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ba)

# ---------------------------------------------------------------------------
# PNG writer (RGBA)
# ---------------------------------------------------------------------------

def write_rgba(path: Path, w: int, h: int, px):
    raw = bytearray()
    for y in range(h):
        raw.append(0)
        base = y * w
        for x in range(w):
            p = px[base + x]
            raw.extend(p if len(p) == 4 else (p[0], p[1], p[2], 255))
    ihdr = struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0)
    data = (b"\x89PNG\r\n\x1a\n" + ba.png_chunk(b"IHDR", ihdr) +
            ba.png_chunk(b"IDAT", zlib.compress(bytes(raw), 9)) +
            ba.png_chunk(b"IEND", b""))
    path.write_bytes(data)


def parse_words(text: str, array_name: str):
    m = re.search(r"static const uint16_t\s+" + re.escape(array_name) + r"\[[^\]]+\]\s*=\s*\{(.*?)\};", text, re.S)
    if not m:
        raise RuntimeError(f"Array {array_name} not found")
    return [int(v, 16) for v in re.findall(r"0x[0-9a-fA-F]+", m.group(1))]


def decode_page(words, clut, chroma=True):
    """Unpack one 256x256 4-bit page into a 256*256 list of RGBA tuples."""
    out = [None] * (256 * 256)
    rgb = [(0, 0, 0)] + [((w & 31) << 3, ((w >> 5) & 31) << 3, ((w >> 10) & 31) << 3) for w in clut[1:]]
    for y in range(256):
        for wx in range(64):
            word = words[y * 64 + wx]
            for k in range(4):
                idx = (word >> (4 * k)) & 15
                if idx == 0:
                    out[y * 256 + wx * 4 + k] = (0, 0, 0, 0) if chroma else (rgb[1][0], rgb[1][1], rgb[1][2], 255)
                else:
                    r, g, b = rgb[idx]
                    out[y * 256 + wx * 4 + k] = (r, g, b, 255)
    return out


def crop(page, w_page, x0, y0, w, h):
    return [page[(y0 + y) * w_page + (x0 + x)] for y in range(h) for x in range(w)]


# ---------------------------------------------------------------------------
# 1. Static environment & overworld & fx & ui & icons from VRAM
# ---------------------------------------------------------------------------
env_txt = (GEN / "environment_atlas.h").read_text()
env_page = decode_page(parse_words(env_txt, "ald_environment_atlas"), parse_words(env_txt, "ald_environment_clut"), False)
write_rgba(OUT / "env_atlas.png", 256, 256, env_page)

ow_txt = (GEN / "overworld_atlas.h").read_text()
ow_page = decode_page(parse_words(ow_txt, "ald_overworld_atlas"), parse_words(ow_txt, "ald_overworld_clut"), False)
write_rgba(OUT / "ow_atlas.png", 256, 256, ow_page)

fx_txt = (GEN / "fx_atlas.h").read_text()
fx_full = decode_page(parse_words(fx_txt, "ald_fx_atlas"), parse_words(fx_txt, "ald_fx_clut"), True)
write_rgba(OUT / "fx_atlas.png", 256, 128, crop(fx_full, 256, 0, 0, 256, 128))

ui_txt = (GEN / "ui_atlas.h").read_text()
ui_full = decode_page(parse_words(ui_txt, "ald_ui_atlas"), parse_words(ui_txt, "ald_ui_clut"), True)
write_rgba(OUT / "ui_atlas.png", 256, 128, crop(ui_full, 256, 0, 0, 256, 128))

ic_txt = (GEN / "overworld_icons_atlas.h").read_text()
ic_full = decode_page(parse_words(ic_txt, "ald_overworld_icons_atlas"), parse_words(ic_txt, "ald_overworld_icons_clut"), True)
write_rgba(OUT / "icons_atlas.png", 256, 64, crop(ic_full, 256, 0, 0, 256, 64))

# ---------------------------------------------------------------------------
# 2. Hero + NPC variants (256x512: two stacked 256x256 VRAM pages)
# ---------------------------------------------------------------------------
hero_txt = (GEN / "hero_atlas.h").read_text()
hp_a = decode_page(parse_words(hero_txt, "ald_hero_page_a"), parse_words(hero_txt, "ald_hero_clut"), True)
hp_b = decode_page(parse_words(hero_txt, "ald_hero_page_b"), parse_words(hero_txt, "ald_hero_clut"), True)
hero_full = hp_a + hp_b
write_rgba(OUT / "hero_atlas.png", 256, 512, hero_full)


def tint_red_cloak(base, target):
    """Recolour the crimson cloak pixels to another colour ramp, preserving steel & dark outlines."""
    tr, tg, tb = target
    out = []
    for p in base:
        r, g, b, a = p
        if a == 0:
            out.append(p)
            continue
        # Reds of the cloak have R clearly above G and close-ish B (burgundy).
        if r - g >= 14 and r >= b:
            lum = (r * 3 + g * 5 + b * 2) / 10.0
            k = lum / 90.0
            nr = min(255, int(tr * k * 1.15))
            ng = min(255, int(tg * k * 1.15))
            nb = min(255, int(tb * k * 1.15))
            out.append((nr & ~7, ng & ~7, nb & ~7, a))
        else:
            out.append(p)
    return out


write_rgba(OUT / "npc_warden.png", 256, 512, tint_red_cloak(hero_full, (56, 96, 44)))
write_rgba(OUT / "npc_merchant.png", 256, 512, tint_red_cloak(hero_full, (68, 78, 138)))
write_rgba(OUT / "npc_lampkeeper.png", 256, 512, tint_red_cloak(hero_full, (108, 92, 62)))
write_rgba(OUT / "npc_smith.png", 256, 512, tint_red_cloak(hero_full, (120, 66, 38)))
write_rgba(OUT / "npc_priest.png", 256, 512, tint_red_cloak(hero_full, (156, 126, 56)))

# ---------------------------------------------------------------------------
# 3. Enemy palette swaps from packed 4-bit indices -> 15-colour CLUT
# ---------------------------------------------------------------------------
en_txt = (GEN / "enemy_atlas.h").read_text()
en_words_a = parse_words(en_txt, "ald_enemy_page_a")
en_words_b = parse_words(en_txt, "ald_enemy_page_b")
en_clut = parse_words(en_txt, "ald_enemy_clut")
en_base_rgb = [(0, 0, 0)] + [((w & 31) << 3, ((w >> 5) & 31) << 3, ((w >> 10) & 31) << 3) for w in en_clut[1:]]

# Order CLUT entries 1..15 by luminance so a 15-step ramp maps smoothly.
en_luma_order = sorted(range(1, 16), key=lambda i: sum(en_base_rgb[i]))


def ramp_color(stops, t):
    t = max(0.0, min(1.0, t))
    pos = t * (len(stops) - 1)
    i = min(len(stops) - 2, int(pos))
    f = pos - i
    a, b = stops[i], stops[i + 1]
    return (int(a[0] + (b[0] - a[0]) * f), int(a[1] + (b[1] - a[1]) * f), int(a[2] + (b[2] - a[2]) * f))


def make_enemy_variant(stops, metal_entries=()):
    lut = [None] * 16
    rank_of = {entry: idx for idx, entry in enumerate(en_luma_order)}
    for entry in range(1, 16):
        c = ramp_color(stops, rank_of[entry] / 14.0)
        if entry in metal_entries:
            r, g, b = en_base_rgb[entry]
            l = (r + g + b) // 3
            c = (int(c[0] * 0.35 + l * 0.65), int(c[1] * 0.35 + l * 0.65), int(c[2] * 0.35 + l * 0.65))
        c = (min(248, c[0]) & ~7, min(248, c[1]) & ~7, min(248, c[2]) & ~7)
        lut[entry] = c
    pages = []
    for words in (en_words_a, en_words_b):
        buf = [None] * (256 * 256)
        for y in range(256):
            for wx in range(64):
                word = words[y * 64 + wx]
                for k in range(4):
                    idx = (word >> (4 * k)) & 15
                    if idx == 0:
                        buf[y * 256 + wx * 4 + k] = (0, 0, 0, 0)
                    else:
                        r, g, b = lut[idx]
                        buf[y * 256 + wx * 4 + k] = (r, g, b, 255)
        pages.append(buf)
    return pages[0] + pages[1]


en_a_direct = decode_page(en_words_a, en_clut, True)
en_b_direct = decode_page(en_words_b, en_clut, True)
write_rgba(OUT / "enemy_sentinel.png", 256, 512, en_a_direct + en_b_direct)
write_rgba(OUT / "enemy_skeleton.png", 256, 512, make_enemy_variant([(22, 18, 12), (74, 64, 44), (152, 138, 100), (218, 204, 162), (248, 240, 212)], metal_entries=(12, 14)))
write_rgba(OUT / "enemy_wraith.png", 256, 512, make_enemy_variant([(18, 26, 32), (48, 72, 80), (96, 134, 140), (158, 198, 200), (228, 248, 246)]))
write_rgba(OUT / "enemy_revenant.png", 256, 512, make_enemy_variant([(20, 16, 18), (50, 30, 30), (92, 44, 36), (138, 72, 54), (192, 132, 102)], metal_entries=(8, 10, 12, 13, 14, 15)))
write_rgba(OUT / "enemy_wight.png", 256, 512, make_enemy_variant([(14, 14, 24), (44, 44, 68), (92, 94, 122), (156, 158, 182), (224, 226, 242)], metal_entries=(12, 15)))

# ---------------------------------------------------------------------------
# 4. Village Architecture Atlas (Step 3.1): 16 tiles of 64x64 in 256x256
# ---------------------------------------------------------------------------
rng = random.Random(413)


def q5(v):
    v = max(0, min(31, int(round(v))))
    return v << 3


def noisy(rgb, spread=12):
    d = rng.randint(-spread, spread)
    return (q5((rgb[0] + d) / 8), q5((rgb[1] + d) / 8), q5((rgb[2] + d) / 8))


def blank_tile(fill):
    return [noisy(fill, 10) for _ in range(64 * 64)]


def fill_rect(t, x0, y0, w, h, rgb, spread=8):
    for y in range(y0, y0 + h):
        for x in range(x0, x0 + w):
            if 0 <= x < 64 and 0 <= y < 64:
                t[y * 64 + x] = noisy(rgb, spread) if spread else (q5(rgb[0] / 8), q5(rgb[1] / 8), q5(rgb[2] / 8))


village_tiles = []

# (0,0) Timber-framed plaster wall
t = blank_tile((132, 124, 108))
for b in (0, 29, 60):
    fill_rect(t, b, 0, 4, 64, (58, 42, 30), 7)
for b in (0, 60):
    fill_rect(t, 0, b, 64, 4, (58, 42, 30), 7)
# diagonal brace
for i in range(24):
    for w in range(3):
        xx, yy = 4 + i + w, 34 + i
        if xx < 29 and yy < 60:
            t[yy * 64 + xx] = noisy((62, 46, 32), 6)
village_tiles.append(t)

# (1,0) Timber wall with small dark shuttered window
t = list(village_tiles[0])
fill_rect(t, 20, 20, 24, 24, (56, 40, 28), 5)
fill_rect(t, 24, 24, 16, 16, (20, 20, 24), 4)
fill_rect(t, 31, 24, 2, 16, (64, 48, 34), 4)
fill_rect(t, 24, 31, 16, 2, (64, 48, 34), 4)
fill_rect(t, 18, 43, 28, 3, (70, 52, 36), 5)
village_tiles.append(t)

# (2,0) Warm lit lattice window
t = blank_tile((118, 110, 96))
fill_rect(t, 0, 0, 64, 4, (52, 40, 30), 5)
fill_rect(t, 0, 60, 64, 4, (52, 40, 30), 5)
fill_rect(t, 14, 10, 36, 46, (48, 34, 24), 5)
for y in range(14, 52):
    for x in range(18, 46):
        # warm lantern glow gradient
        dx, dy = (x - 32) / 16.0, (y - 32) / 20.0
        fall = max(0.0, 1.0 - math.sqrt(dx * dx + dy * dy) * 0.75)
        col = (int(110 + 140 * fall), int(66 + 110 * fall), int(28 + 40 * fall))
        if (x - 18) % 8 == 0 or (y - 14) % 10 == 0:
            col = (44, 30, 20)
        t[y * 64 + x] = (q5(col[0] / 8), q5(col[1] / 8), q5(col[2] / 8))
fill_rect(t, 12, 55, 40, 4, (64, 50, 38), 6)
village_tiles.append(t)

# (3,0) Mossy stone foundation wall (ashlar courses)
t = blank_tile((76, 76, 74))
for row in range(4):
    y0 = row * 16
    off = 0 if row % 2 == 0 else 16
    for x in range(64):
        for y in range(y0, y0 + 16):
            mortar = (y - y0 < 2) or ((x + off) % 32 < 2)
            base = (48, 48, 50) if mortar else (92, 90, 84)
            if not mortar and rng.random() < 0.06:
                base = (62, 76, 50)  # moss speck
            t[y * 64 + x] = noisy(base, 8)
village_tiles.append(t)

# (0,1) Blue-grey slate roof shingles
t = [noisy((52, 58, 68), 6) for _ in range(64 * 64)]
for row in range(8):
    y0 = row * 8
    off = 4 if row % 2 else 0
    for x in range(64):
        for y in range(y0, min(64, y0 + 8)):
            edge = (y == y0 + 7)
            seam = ((x + off) % 12 == 0)
            col = (30, 32, 40) if edge else ((38, 42, 50) if seam else (68 + (row % 2) * 5, 76 + (row % 3) * 4, 90))
            if not edge and not seam and rng.random() < 0.035:
                col = (58, 72, 48)
            t[y * 64 + x] = noisy(col, 5)
village_tiles.append(t)

# (1,1) Dark weathered slate roof
t = []
for row in range(8):
    pass
base_slate = village_tiles[4]
for p in base_slate:
    t.append((max(0, int(p[0] * 0.72)) & ~7, max(0, int(p[1] * 0.74)) & ~7, max(0, int(p[2] * 0.80)) & ~7))
village_tiles.append(t)

# (2,1) Golden-brown straw thatch
t = blank_tile((118, 96, 56))
for x in range(64):
    shade = rng.choice([-18, -10, 0, 8, 14])
    for y in range(64):
        if y % 16 == 15:
            c = (58, 46, 26)
        else:
            c = (122 + shade, 100 + shade, 58 + shade // 2)
        t[y * 64 + x] = noisy(c, 7)
village_tiles.append(t)

# (3,1) Heavy grey stone slab roof (dwarven keeps)
t = blank_tile((84, 84, 86))
for row in range(4):
    for x in range(64):
        for y in range(row * 16, row * 16 + 16):
            line = (y - row * 16 in (0, 1)) or ((x + row * 8) % 32 in (0, 1))
            t[y * 64 + x] = noisy((50, 50, 54) if line else (104, 104, 108), 6)
village_tiles.append(t)

# (0,2) Wooden door in timber frame
t = list(village_tiles[0])
fill_rect(t, 16, 8, 32, 56, (54, 38, 26), 4)
for px in range(20, 46, 6):
    fill_rect(t, px, 12, 5, 52, (86, 60, 38), 8)
fill_rect(t, 20, 22, 26, 3, (42, 42, 46), 4)
fill_rect(t, 20, 46, 26, 3, (42, 42, 46), 4)
fill_rect(t, 38, 33, 4, 5, (130, 120, 88), 3)
village_tiles.append(t)

# (1,2) Vertical timber planks (palisade, docks, stalls)
t = [noisy((86, 62, 40), 9) for _ in range(64 * 64)]
for x in range(64):
    plank_edge = (x % 10 == 0)
    grain = rng.random() < 0.12
    for y in range(64):
        if plank_edge:
            c = (46, 32, 22)
        elif grain:
            c = (68, 48, 32)
        else:
            c = (92 + (x // 10) % 3 * 6, 66, 42)
        t[y * 64 + x] = noisy(c, 6)
village_tiles.append(t)

# (2,2) House Alderich crimson banner with golden tree & crown
t = [noisy((112, 24, 28), 8) for _ in range(64 * 64)]
fill_rect(t, 0, 0, 64, 5, (170, 130, 52), 4)
fill_rect(t, 4, 5, 2, 56, (150, 116, 48), 4)
fill_rect(t, 58, 5, 2, 56, (150, 116, 48), 4)
gold = (212, 172, 78)


def gpx(x, y, w=1, h=1):
    fill_rect(t, x, y, w, h, gold, 3)


# Tree trunk + canopy (sigil: tree entwined with a crown)
gpx(30, 30, 4, 18)
for yy in range(18, 34):
    half = int(12 * math.sin(((yy - 18) / 16.0) * math.pi)) + 2
    gpx(32 - half, yy, half * 2, 1)
# Crown above
gpx(22, 10, 20, 5)
gpx(22, 5, 3, 6)
gpx(30, 3, 4, 8)
gpx(39, 5, 3, 6)
village_tiles.append(t)

# (3,2) Red & cream striped market awning
t = blank_tile((160, 148, 128))
for x in range(64):
    stripe = (x // 8) % 2 == 0
    for y in range(64):
        shade = -14 if y % 12 > 9 else 0
        base = (152 + shade, 38 + shade, 36 + shade) if stripe else (178 + shade, 166 + shade, 140 + shade)
        t[y * 64 + x] = noisy(base, 5)
village_tiles.append(t)

# (0,3) Thornwood Wardens green banner with gold leaf
t = [noisy((38, 74, 40), 8) for _ in range(64 * 64)]
fill_rect(t, 0, 0, 64, 4, (168, 140, 66), 4)
for i in range(30):
    xx = int(32 + math.sin(i * 0.2) * 6)
    yy = 12 + i
    t[yy * 64 + xx] = noisy((198, 170, 80), 4)
    w = int(8 * math.sin((i / 30.0) * math.pi)) + 1
    for dx in range(-w, w + 1):
        if xx + dx < 64 and abs(dx) < w:
            t[yy * 64 + xx + dx] = noisy((72, 128, 64) if i % 2 else (186, 162, 74), 6)
village_tiles.append(t)

# (1,3) Forge hearth with glowing coals
t = blank_tile((58, 48, 44))
for y in range(12, 54):
    for x in range(8, 56):
        glow = math.sin(x * 0.4) * math.cos(y * 0.35) + rng.uniform(-0.6, 0.8)
        if glow > 0.85:
            c = (240, 180, 64)
        elif glow > 0.2:
            c = (206, 76, 26)
        else:
            c = (52, 32, 28)
        t[y * 64 + x] = noisy(c, 6)
village_tiles.append(t)

# (2,3) Mud / dirt path
t = [noisy((86, 72, 54), 14) for _ in range(64 * 64)]
for _ in range(40):
    cx, cy = rng.randrange(64), rng.randrange(64)
    fill_rect(t, cx, cy, rng.randint(2, 5), rng.randint(1, 3), (104, 96, 84), 10)
village_tiles.append(t)

# (3,3) Wooden signboard with carved frame
t = [noisy((104, 76, 46), 8) for _ in range(64 * 64)]
for y in range(0, 64, 16):
    fill_rect(t, 0, y, 64, 2, (58, 40, 26), 4)
fill_rect(t, 6, 12, 52, 40, (124, 92, 56), 8)
fill_rect(t, 6, 12, 52, 3, (68, 48, 30), 4)
fill_rect(t, 6, 49, 52, 3, (68, 48, 30), 4)
# carved pseudo-runes
for r in range(3):
    for c in range(7):
        xx, yy = 13 + c * 6, 19 + r * 10
        fill_rect(t, xx, yy, 2, 6, (56, 40, 26), 2)
        if (r + c) % 2 == 0:
            fill_rect(t, xx - 1, yy + 2, 4, 2, (56, 40, 26), 2)
village_tiles.append(t)

village_atlas = [(24, 24, 24, 255)] * (256 * 256)
for i, tile in enumerate(village_tiles):
    ox, oy = (i % 4) * 64, (i // 4) * 64
    for y in range(64):
        for x in range(64):
            r, g, b = tile[y * 64 + x]
            village_atlas[(oy + y) * 256 + (ox + x)] = (r, g, b, 255)
write_rgba(OUT / "village_atlas.png", 256, 256, village_atlas)

# ---------------------------------------------------------------------------
# 5. Custom Boss Sprite Sheet: THE CROWNED LICH (Step 4.3)
#    6 poses -> 80x128 cells, 3x2 on one 256x256 VRAM page (same layout as enemy)
# ---------------------------------------------------------------------------
CELL_W, CELL_H = 80, 128
pose_order = ["idle", "walk", "windup", "slash", "cast", "collapse"]
cells, boxes, dims_list = [], [], []
for name in pose_order:
    w, h, rgb = ba.read_png(ROOT / "scripts" / "boss_src" / f"{name}.png")
    keyed = ba.key_cell(rgb, w, h, True)
    box = ba.content_box(keyed, w, h)
    print(f"Boss pose {name}: source {w}x{h}, trimmed box {box}")
    cells.append(keyed)
    boxes.append(box)
    dims_list.append((w, h))

union = None
for b in boxes:
    if b is None:
        continue
    if union is None:
        union = list(b)
    else:
        union = [min(union[0], b[0]), min(union[1], b[1]), max(union[2], b[2]), max(union[3], b[3])]
uw, uh = union[2] - union[0] + 1, union[3] - union[1] + 1
scale_q12 = min((CELL_W << 12) // uw, (CELL_H << 12) // uh)
print("Boss scale_q12:", scale_q12, "-> effective texel width of union:", (uw * scale_q12) >> 12)

page_argb = [None] * (256 * 256)
placed = []
for i, cell in enumerate(cells):
    sw, sh = dims_list[i]
    canvas, rect = ba.place_frame(cell, sw, sh, boxes[i], scale_q12, CELL_W, CELL_H)
    placed.append(rect)
    ox, oy = (i % 3) * CELL_W, (i // 3) * CELL_H
    for y in range(CELL_H):
        for x in range(CELL_W):
            page_argb[(oy + y) * 256 + (ox + x)] = canvas[y * CELL_W + x]

content = list(placed[0])
for r in placed[1:]:
    content = [min(content[0], r[0]), min(content[1], r[1]), max(content[2], r[2]), max(content[3], r[3])]
cu, cv = content[0], content[1]
cw, ch = content[2] - content[0] + 1, content[3] - content[1] + 1

palette5 = ba.build_clut([page_argb])
q_indices = ba.quantize_page(page_argb, palette5)
boss_rgba = []
for idx in q_indices:
    if idx == 0:
        boss_rgba.append((0, 0, 0, 0))
    else:
        r5, g5, b5 = palette5[idx]
        boss_rgba.append((r5 << 3, g5 << 3, b5 << 3, 255))

write_rgba(OUT / "boss_atlas.png", 256, 256, boss_rgba)
print(f"Boss content box: u={cu}, v={cv}, w={cw}, h={ch}")

# Debug preview with checkerboard so we can visually verify poses + transparency.
prev = []
for y in range(512):
    for x in range(512):
        sx, sy = x // 2, y // 2
        r, g, b, a = boss_rgba[sy * 256 + sx]
        if a == 0:
            c = 46 if ((sx // 8 + sy // 8) & 1) else 68
            prev.append((c, c, c + 4, 255))
        else:
            prev.append((r, g, b, 255))
# Debug preview omitted from production runs.

# Metadata TS file with exact UVs in pixel space (top-left origin).
hero_frames = []
for f in range(16):
    page = 0 if f < 8 else 1
    u = (f % 4) * 64
    v = (0 if (f % 8) < 4 else 128)
    hero_frames.append({"u": u + 1, "y": page * 256 + v + 70, "w": 62, "h": 58, "pivotX": 64, "pivotY": 59})
# Use exact pivot arrays from hero_atlas.h
mpx = re.search(r"ald_hero_frame_pivot_x\[[^\]]+\]\s*=\s*\{(.*?)\};", hero_txt, re.S).group(1)
mpy = re.search(r"ald_hero_frame_pivot_y\[[^\]]+\]\s*=\s*\{(.*?)\};", hero_txt, re.S).group(1)
pxs = [int(v) for v in re.findall(r"-?\d+", mpx)]
pys = [int(v) for v in re.findall(r"-?\d+", mpy)]
for f in range(16):
    hero_frames[f]["pivotX"] = pxs[f]
    hero_frames[f]["pivotY"] = pys[f]

en_u = [int(v) for v in re.findall(r"\d+", re.search(r"ald_enemy_frame_u\[[^\]]+\]\s*=\s*\{(.*?)\};", en_txt, re.S).group(1))]
en_v = [int(v) for v in re.findall(r"\d+", re.search(r"ald_enemy_frame_v\[[^\]]+\]\s*=\s*\{(.*?)\};", en_txt, re.S).group(1))]
en_p = [int(v) for v in re.findall(r"\d+", re.search(r"ald_enemy_frame_page\[[^\]]+\]\s*=\s*\{(.*?)\};", en_txt, re.S).group(1))]
en_px = [int(v) for v in re.findall(r"\d+", re.search(r"ald_enemy_frame_pivot_x\[[^\]]+\]\s*=\s*\{(.*?)\};", en_txt, re.S).group(1))]
en_py = [int(v) for v in re.findall(r"\d+", re.search(r"ald_enemy_frame_pivot_y\[[^\]]+\]\s*=\s*\{(.*?)\};", en_txt, re.S).group(1))]
enemy_frames = []
for f in range(12):
    enemy_frames.append({
        "u": en_u[f] + 1,
        "y": en_p[f] * 256 + en_v[f] + 46,
        "w": 77, "h": 82,
        "pivotX": en_px[f], "pivotY": en_py[f],
    })

boss_frames = []
for i in range(6):
    boss_frames.append({
        "u": (i % 3) * 80 + cu,
        "y": (i // 3) * 128 + cv,
        "w": cw, "h": ch,
    })

ts = f"""// AUTO-GENERATED by scripts/build_ps1_assets.py from the PS1 VRAM headers.
// Pixel coordinates (u, y) are in the top-left origin of the PNGs; use frameUV()
// helper which converts to Three.js bottom-left UV space.

export interface FrameRect {{ u: number; y: number; w: number; h: number; pivotX?: number; pivotY?: number }}

export const HERO_FRAMES: FrameRect[] = {json.dumps(hero_frames)};
export const HERO_DIMS = {{ halfW: 46, height: 87, w: 92 }};
export const HERO_TEX_SIZE = {{ w: 256, h: 512 }};

// Enemy frame index = row*4 + col:
// row 0: 0=idle_front, 1=idle_back(away), 2=idle_right, 3=march_right
// row 1: 4=windup_a, 5=windup_b, 6=slam, 7=recover
// row 2: 8=hurt, 9=crumble_a, 10=crumble_b, 11=collapse
export const ENEMY_FRAMES: FrameRect[] = {json.dumps(enemy_frames)};
export const ENEMY_DIMS = {{ halfW: 34, height: 132, w: 68 }};
export const ENEMY_TEX_SIZE = {{ w: 256, h: 512 }};

// Boss frame index: 0=idle, 1=walk, 2=windup, 3=slash, 4=cast, 5=collapse
export const BOSS_FRAMES: FrameRect[] = {json.dumps(boss_frames)};
export const BOSS_TEX_SIZE = {{ w: 256, h: 256 }};

// UI ornament rects inside ui_atlas.png (256x128)
export const UI_RECTS = {{
  capLeft: {{ u: 29, y: 13, w: 29, h: 38 }},
  capRight: {{ u: 198, y: 13, w: 29, h: 38 }},
  flourish: {{ u: 134, y: 82, w: 116, h: 28 }},
  divider: {{ col: 0, row: 1 }},
  bossPlate: {{ col: 1, row: 1 }},
}};
"""
(ROOT / "src" / "game").mkdir(parents=True, exist_ok=True)
(ROOT / "src" / "game" / "ps1Sprites.ts").write_text(ts)
print("Wrote src/game/ps1Sprites.ts and all textures in", OUT)
