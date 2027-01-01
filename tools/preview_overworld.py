#!/usr/bin/env python3
"""Host-side simulation of src/overworld.c's bake, used to verify the terrain
is sane before the MIPS build.  Mirrors the C integer math exactly (uint32
wrap-around included) and renders a preview PNG of the map + the START-map
overlay layout.  Development tool, not shipped."""

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / 'tools'))
from build_atlases import write_rgb_png, read_png  # noqa: E402

GRID_N = 33
TILE_N = 32
SPACING = 50
HALF = 800
WATER = 0
SEA_START = -450

BIOME_NAMES = ['grass','forest','water_deep','water_shallow','water_foam','shore',
               'road','road_worn','road_moss','road_moss_worn','rock','rock_snow','ash','ash_bone']
BIOME_COLORS = [(56,102,48),(32,60,34),(26,52,92),(38,76,122),(66,116,156),(122,114,90),
                (118,112,98),(104,98,86),(88,102,64),(84,90,62),(98,94,88),(158,154,142),
                (114,110,102),(140,136,124)]

M = 0xFFFFFFFF

def u32(v):
    return v & M

def noise_hash(x, y, seed):
    h = u32(x * 374761393 + y * 668265263 + seed * 2246822519)
    h = u32(u32(h ^ (h >> 13)) * 1274126177)
    h ^= h >> 16
    return h & 1023

def smooth_step(t):
    return (t * t * (3072 - 2 * t)) >> 20

def value_noise(x, z, cell, seed):
    fx = int(x // cell)
    fz = int(z // cell)
    tx = (x - fx * cell) * 1024 // cell
    tz = (z - fz * cell) * 1024 // cell
    sx = smooth_step(tx)
    sz = smooth_step(tz)
    a, b, c, d = (noise_hash(fx, fz, seed), noise_hash(fx + 1, fz, seed),
                  noise_hash(fx, fz + 1, seed), noise_hash(fx + 1, fz + 1, seed))
    top = a + (((b - a) * sx) >> 10)
    bot = c + (((d - c) * sx) >> 10)
    return top + (((bot - top) * sz) >> 10)

ANCHORS = [(71,24,168,10),(65,18,118,9),(80,44,38,9),(84,54,30,7),(47,46,26,9),
           (61,40,-64,8),(60,35,-30,5),(46,83,-16,12),(50,79,-12,8)]

def isqrt(v):
    return int(v ** 0.5)

TOWNS = [((t['atlas']['x'] - 50) * 16, (t['atlas']['y'] - 50) * 16) for t in
         __import__('json').load(open('data/upstream/towns.json'))['towns']]

def lift_town(x, z, h):
    for tx, tz in TOWNS:
        dx, dz = x - tx, z - tz
        d2 = dx * dx + dz * dz
        if d2 < 55 * 55:
            dist = isqrt(d2)
            if h < 8:
                h += (8 - h) * (55 - dist) // 55
    return h

def world_to_atlas(w):
    if w < -HALF:
        return 0
    a = (w + HALF) // 16
    return min(100, a)

def height_at(x, z):
    h = (value_noise(x + HALF, z + HALF, 150, 17) * 46) >> 10
    h += (value_noise(x + HALF, z + HALF, 62, 41) * 16) >> 10
    ax, az = world_to_atlas(x), world_to_atlas(z)
    for pax, paz, ph, pr in ANCHORS:
        dx, dz = ax - pax, az - paz
        d2 = dx * dx + dz * dz
        r2 = pr * pr
        if d2 < r2:
            h += (ph * (r2 - d2)) // r2
    coast = SEA_START + ((value_noise(x + HALF, z + HALF, 80, 77) - 512) >> 3)
    if x < coast:
        h -= ((coast - x) * 12) >> 4
    ldx, ldz = ax - 61, az - 40
    in_lake = ldx * ldx + ldz * ldz < 100
    if not in_lake and x >= coast and h < 3:
        h = 3
    h = lift_town(x, z, h)
    return h

def in_mournlands(cz):
    return cz > (74 - 50) * 16

def in_ashen(cx, cz):
    return cx > (58 - 50) * 16 and cz < (30 - 50) * 16

def in_thornwood(cx, cz):
    return (cx > (68 - 50) * 16 and cz > (36 - 50) * 16 and cz < (66 - 50) * 16)

towns = json.load(open('data/upstream/towns.json'))['towns']
by_id = {t['id']: t for t in towns}

def classify(i, j, h):
    cx = -HALF + i * SPACING + SPACING // 2
    cz = -HALF + j * SPACING + SPACING // 2
    v = noise_hash(i * 2 + 1, j * 2 + 1, 91)
    if h <= WATER:
        biome = 2 if h < -10 else 3
    elif h <= 3:
        biome = 5
    elif in_mournlands(cz):
        biome = 12 if (v & 3) == 0 else 12 - 1
        biome = 12 if (v & 3) == 0 else 12
        biome = 13 if (v & 3) == 0 else 12
    elif in_ashen(cx, cz):
        biome = 11 if (cz < -430 and (v & 1)) else 10
    elif in_thornwood(cx, cz):
        biome = 1
    else:
        biome = 0
    return biome

ROADS = [("alderhelm","hearthcross"),("hearthcross","ravensbridge"),("ravensbridge","silverford"),
         ("silverford","barrowgate"),("barrowgate","velmora-ruin"),("ravensbridge","stormhaven"),
         ("stormhaven","hollow-quay"),("hollow-quay","saltmere"),("stormhaven","saltmere"),
         ("hearthcross","thornhollow"),("thornhollow","thornwatch"),("thornhollow","eastern-ford"),
         ("alderhelm","lamp-shore"),("lamp-shore","mirrormere"),("mirrormere","silverford"),
         ("alderhelm","highcrag"),("highcrag","ironhold")]

def atlas_world(t):
    return ((t['atlas']['x'] - 50) * 16, (t['atlas']['y'] - 50) * 16)

def dist_sq_seg(px, pz, ax, az, bx, bz):
    abx, abz = bx - ax, bz - az
    apx, apz = px - ax, pz - az
    length_sq = abx * abx + abz * abz
    if length_sq == 0:
        return apx * apx + apz * apz
    t = apx * abx + apz * abz
    if t <= 0:
        return apx * apx + apz * apz
    if t >= length_sq:
        return (px - bx) ** 2 + (pz - bz) ** 2
    cx = ax + (t * abx) // length_sq
    cz = az + (t * abz) // length_sq
    return (px - cx) ** 2 + (pz - cz) ** 2

road_pts = []
for a, b in ROADS:
    if a in by_id and b in by_id:
        road_pts.append((atlas_world(by_id[a]), atlas_world(by_id[b])))

heights = [[0] * GRID_N for _ in range(GRID_N)]
for j in range(GRID_N):
    for i in range(GRID_N):
        x = -HALF + i * SPACING
        z = -HALF + j * SPACING
        heights[j][i] = max(-320, min(320, height_at(x, z)))

tile_biome = [[0] * TILE_N for _ in range(TILE_N)]
tile_h = [[0] * TILE_N for _ in range(TILE_N)]
for j in range(TILE_N):
    for i in range(TILE_N):
        h = (heights[j][i] + heights[j][i + 1] + heights[j + 1][i] + heights[j + 1][i + 1]) >> 2
        biome = classify(i, j, h)
        cx = -HALF + i * SPACING + SPACING // 2
        cz = -HALF + j * SPACING + SPACING // 2
        if biome in (0, 1, 12, 13, 10, 11):
            for (ax, az), (bx, bz) in road_pts:
                if dist_sq_seg(cx, cz, ax, az, bx, bz) < 28 * 28:
                    v = noise_hash(i * 2 + 1, j * 2 + 1, 91)
                    biome = [6, 7, 8, 9][v & 3]
                    break
        tile_biome[j][i] = biome
        tile_h[j][i] = h

# foam pass
for j in range(TILE_N):
    for i in range(TILE_N):
        if tile_biome[j][i] != 3:
            continue
        land = False
        for dj in (-1, 0, 1):
            for di in (-1, 0, 1):
                ni, nj = i + di, j + dj
                if 0 <= ni < TILE_N and 0 <= nj < TILE_N:
                    if tile_biome[nj][ni] not in (2, 3):
                        land = True
        if land:
            tile_biome[j][i] = 4

print('min height', min(map(min, heights)), 'max', max(map(max, heights)))
for t in towns:
    wx, wz = atlas_world(t)
    h = height_at(wx, wz)
    print('%-14s atlas(%3d,%3d) world(%5d,%5d) h=%4d %s' %
          (t['id'], t['atlas']['x'], t['atlas']['y'], wx, wz, h,
           'WATER!' if h <= 0 else 'ok'))
print('road tiles', sum(row.count(6) + row.count(7) + row.count(8) + row.count(9) for row in tile_biome))
from collections import Counter
c = Counter(b for row in tile_biome for b in row)
for b in sorted(c):
    print('biome %-14s %4d' % (BIOME_NAMES[b], c[b]))

# Render the map 4x for eyeballing
scale = 8
img = [(0, 0, 0)] * (TILE_N * scale * TILE_N * scale)
for j in range(TILE_N):
    for i in range(TILE_N):
        col = BIOME_COLORS[tile_biome[j][i]]
        for dy in range(scale):
            for dx in range(scale):
                img[(j * scale + dy) * TILE_N * scale + i * scale + dx] = col

# Settlement dots (white) and ruins (red) only; roads are terrain now.
def setpix(x, y, col):
    if 0 <= x < TILE_N * scale and 0 <= y < TILE_N * scale:
        img[y * TILE_N * scale + x] = col
RUINS = [("velmora","velmora-ruin",26,18),("embervein","highcrag",-44,-34),("eastern-ford","eastern-ford",30,24),
         ("sunken-bell","ravensbridge",38,26),("barrowgate","barrowgate",32,-22),("spire","alderhelm",32,-26),
         ("hollow-quay","hollow-quay",32,-18)]
for t in towns:
    wx, wz = atlas_world(t)
    px = (wx + HALF) * TILE_N * scale // 1600
    py = (wz + HALF) * TILE_N * scale // 1600
    for dy in (-1, 0, 1):
        for dx in (-1, 0, 1):
            setpix(px + dx, py + dy, (255, 255, 255))
for _, anchor, dx, dz in RUINS:
    wx, wz = atlas_world(by_id[anchor])
    px = (wx + dx + HALF) * TILE_N * scale // 1600
    py = (wz + dz + HALF) * TILE_N * scale // 1600
    setpix(px, py, (255, 60, 60))
    for d in (-1, 1):
        setpix(px + d, py, (255, 60, 60))
        setpix(px, py + d, (255, 60, 60))

write_rgb_png(Path('assets/overworld_preview.png'), TILE_N * scale, TILE_N * scale, img)
print('wrote assets/overworld_preview.png')
