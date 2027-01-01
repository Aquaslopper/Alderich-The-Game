#!/usr/bin/env python3
"""Build-time chroma-key + PS1 4-bit CLUT quantizer for Alderich's 5 atlases.

Inputs (committed AI-generated master sprite sheets in assets/atlases/):
  hero_atlas.png        4x4 cells of 64x64   (#FF00FF chroma key)
  enemy_atlas.png       4x3 cells of 64x64   (#FF00FF chroma key)
  environment_atlas.png 4x4 cells of 64x64   (opaque, no chroma key)
  fx_atlas.png          4x2 cells of 64x64   (#FF00FF chroma key)
  ui_atlas.png          2x2 cells of 128x64  (#FF00FF chroma key)

For each master sheet this tool:
  1. Slices the sheet on its exact row/column grid.
  2. Resizes each cell with nearest-neighbour sampling (Pillow Image.NEAREST
     semantics, implemented here with stdlib zlib/struct so CI needs no pip
     packages), guaranteeing zero magenta fringe bleeds into cell edges.
  3. Maps any pixel near #FF00FF (R > 190 and G < 70 and B > 190) to
     transparent palette index 0 (VRAM word 0x0000).
  4. Quantizes the remaining pixels into a 15-colour 15-bit BGR CLUT for that
     atlas's 256x256 4-bit VRAM page (median-cut in 5-bit RGB space, weighted
     by perceptual luma).  Entry 0 is reserved for transparent 0x0000 and no
     opaque entry is allowed to equal 0x0000.
  5. Packs 4x 4-bit texels per 16-bit VRAM word (low nibble = leftmost texel)
     and writes src/generated/<name>_atlas.h with page/CLUT coordinates and
     cell layout macros ready for LoadImage().
  6. Writes 4x nearest-neighbour quantized preview PNGs to
     assets/quantized_<name>.png (and assets/preview_hero_atlas.png for the
     historical path) so the exact in-game PS1 palette is visible in the PR.

VRAM map (16-bit words; 1024 x 512 = 1 MiB total):
  framebuffers   x=0..319,    y=0..479     (two 320x240 NTSC buffers)
  BIOS font      x=960..1023, y=0..255     (FntLoad(960, 0))
  hero atlas     x=512..575,  y=0..255     (64 words x 256 lines, tp=0)
  enemy atlas    x=576..639,  y=0..255
  environment    x=640..703,  y=0..255
  fx atlas       x=704..767,  y=0..255
  ui atlas       x=768..831,  y=0..255
  CLUTs          x=512,576,640,704,768, y=256 (16 words each)

Total = 153600 (framebuffers) + 16384 (font) + 5*16384 (atlases) + 80 (CLUTs)
      = 251984 words = 503,968 bytes, comfortably inside PS1's 1 MiB VRAM.
"""

from __future__ import annotations

import argparse
import hashlib
import struct
import zlib
from pathlib import Path
from typing import Dict, List, Sequence, Tuple

ROOT = Path(__file__).resolve().parent.parent
ATLAS_DIR = ROOT / "assets" / "atlases"
HEADER_DIR = ROOT / "src" / "generated"
PREVIEW_DIR = ROOT / "assets"

PAGE_W = 256
PAGE_H = 256
CLUT_COUNT = 16
OPAQUE_COLORS = 15          # index 0 is reserved for transparent 0x0000

RGB = Tuple[int, int, int]
RGB5 = Tuple[int, int, int]

# name -> (cols, rows, cell_w, cell_h, chroma_key, vram_word_x, semantic defines)
AtlasSpec = Tuple[int, int, int, int, bool, int, Tuple[str, ...]]

SPECS: Dict[str, AtlasSpec] = {
    "hero": (
        4, 4, 64, 64, True, 512,
        (
            "DIR_NORTH 0", "DIR_SOUTH 1", "DIR_EAST 2", "ROW_COMBAT 3",
            "COL_IDLE 0", "COL_WALK1 1", "COL_WALK2 2", "COL_WALK3 3",
            "COL_WINDUP 0", "COL_SLASH 1", "COL_GUARD 2", "COL_ROLL_HURT 3",
        ),
    ),
    "enemy": (
        4, 3, 64, 64, True, 576,
        (
            "ROW_FRONT 0", "ROW_ATTACK 1", "ROW_DEATH 2",
            "COL_IDLE_FRONT 0", "COL_IDLE_BACK 1", "COL_IDLE_RIGHT 2",
            "COL_MARCH_RIGHT 3",
            "COL_WINDUP_A 0", "COL_WINDUP_B 1", "COL_SLAM 2", "COL_RECOVER 3",
            "COL_HURT 0", "COL_CRUMBLE_A 1", "COL_CRUMBLE_B 2",
            "COL_COLLAPSE 3",
        ),
    ),
    "environment": (
        4, 4, 64, 64, False, 640,
        (
            "COL_FLAGSTONE_A 0", "COL_FLAGSTONE_B 1",
            "COL_ASHLAR_A 2", "COL_ASHLAR_B 3",
            "COL_ARCH_TRIM_A 0", "COL_ARCH_TRIM_B 1",
            "COL_IRON_GRATE_A 2", "COL_IRON_GRATE_B 3",
            "COL_DARK_WOOD_A 0", "COL_DARK_WOOD_B 1",
            "COL_RELIEF_GARGOYLE 2", "COL_RELIEF_CROSS 3",
            "COL_BATTLEMENT 0", "COL_COBBLE 1",
            "COL_MOSSY_ASHLAR 2", "COL_RIVETED_SLAB 3",
            "ROW_FLOOR 0", "ROW_WALL 0", "ROW_TRIM 1", "ROW_WOOD_RELIEF 2",
            "ROW_STONEWORK 3",
        ),
    ),
    "fx": (
        4, 2, 64, 64, True, 704,
        (
            "ROW_FLAME 0", "ROW_ACTION 1",
            "COL_FLAME0 0", "COL_FLAME1 1", "COL_FLAME2 2", "COL_FLAME3 3",
            "COL_SLASH0 0", "COL_SLASH1 1", "COL_HIT_SPARK 2", "COL_MIST 3",
        ),
    ),
    "ui": (
        2, 2, 128, 64, True, 768,
        (
            "COL_LEFT_CAP 0", "COL_RIGHT_CAP 1",
            "CELL_DIVIDER_ROW 1", "CELL_DIVIDER_COL 0",
            "CELL_BOSS_ROW 1", "CELL_BOSS_COL 1",
        ),
    ),
}


# ---------------------------------------------------------------------------
# Minimal stdlib PNG codec (8-bit RGB / RGBA / grayscale / palette)
# ---------------------------------------------------------------------------

def png_chunk(tag: bytes, payload: bytes) -> bytes:
    return (struct.pack(">I", len(payload)) + tag + payload +
            struct.pack(">I", zlib.crc32(tag + payload) & 0xFFFFFFFF))


def read_png(path: Path) -> Tuple[int, int, List[RGB]]:
    data = path.read_bytes()
    if data[:8] != b"\x89PNG\r\n\x1a\n":
        raise ValueError("not a PNG: %s" % path)
    offset = 8
    width = height = bit_depth = color_type = 0
    idat: List[bytes] = []
    palette: List[RGB] = []
    while offset + 8 <= len(data):
        length = struct.unpack(">I", data[offset:offset + 4])[0]
        tag = data[offset + 4:offset + 8]
        payload = data[offset + 8:offset + 8 + length]
        offset += 12 + length
        if tag == b"IHDR":
            width, height, bit_depth, color_type, _, _, _ = struct.unpack(
                ">IIBBBBB", payload
            )
        elif tag == b"PLTE":
            for i in range(0, len(payload), 3):
                palette.append((payload[i], payload[i + 1], payload[i + 2]))
        elif tag == b"IDAT":
            idat.append(payload)
        elif tag == b"IEND":
            break
    if bit_depth != 8 or color_type not in (0, 2, 3, 6):
        raise ValueError("unsupported PNG format (%d-bit, type %d): %s"
                         % (bit_depth, color_type, path))
    channels = {0: 1, 2: 3, 3: 1, 6: 4}[color_type]
    raw = zlib.decompress(b"".join(idat))
    stride = width * channels
    pixels: List[RGB] = []
    prev = bytearray(stride)
    pos = 0
    for _ in range(height):
        filter_type = raw[pos]
        pos += 1
        line = bytearray(raw[pos:pos + stride])
        pos += stride
        if filter_type == 1:
            for i in range(channels, stride):
                line[i] = (line[i] + line[i - channels]) & 255
        elif filter_type == 2:
            for i in range(stride):
                line[i] = (line[i] + prev[i]) & 255
        elif filter_type == 3:
            for i in range(stride):
                left = line[i - channels] if i >= channels else 0
                line[i] = (line[i] + ((left + prev[i]) >> 1)) & 255
        elif filter_type == 4:
            for i in range(stride):
                a = line[i - channels] if i >= channels else 0
                b = prev[i]
                c = prev[i - channels] if i >= channels else 0
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                pred = a if (pa <= pb and pa <= pc) else (b if pb <= pc else c)
                line[i] = (line[i] + pred) & 255
        elif filter_type != 0:
            raise ValueError("unknown PNG filter %d" % filter_type)
        prev = line
        for i in range(0, stride, channels):
            if color_type == 0:
                v = line[i]
                pixels.append((v, v, v))
            elif color_type == 3:
                pixels.append(palette[line[i]])
            else:
                pixels.append((line[i], line[i + 1], line[i + 2]))
    return width, height, pixels


def write_rgb_png(path: Path, width: int, height: int, pixels: Sequence[RGB]) -> None:
    rows: List[bytes] = []
    for y in range(height):
        row = bytearray([0])
        for x in range(width):
            row.extend(pixels[y * width + x])
        rows.append(bytes(row))
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    png = (b"\x89PNG\r\n\x1a\n" +
           png_chunk(b"IHDR", ihdr) +
           png_chunk(b"IDAT", zlib.compress(b"".join(rows), 9)) +
           png_chunk(b"IEND", b""))
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(png)


# ---------------------------------------------------------------------------
# Grid slicing, nearest-neighbour resize, chroma key
# ---------------------------------------------------------------------------

def is_chroma_magenta(rgb: RGB) -> bool:
    """Map pixels near #FF00FF (R > 190 and G < 70 and B > 190), plus their
    pink anti-aliased fringe, to transparent index 0 (0x0000).  The extended
    test never matches crimson cloth (low B), amber flame (high G, low B) or
    grey mist/silver (near-neutral RGB).
    """
    r, g, b = rgb
    return ((r > 190 and g < 70 and b > 190) or
            (r > 110 and b > 110 and r - g > 45 and b - g > 45))


def nearest_resize(
    src: Sequence[RGB], src_w: int, src_h: int, dst_w: int, dst_h: int
) -> List[RGB]:
    """Pillow Image.NEAREST-equivalent resample; no filtering, no fringe."""
    out: List[RGB] = []
    for y in range(dst_h):
        sy = (y * src_h) // dst_h
        row = src[sy * src_w:(sy + 1) * src_w]
        for x in range(dst_w):
            out.append(row[(x * src_w) // dst_w])
    return out


def slice_atlas(
    name: str, cols: int, rows: int, cell_w: int, cell_h: int, chroma: bool
) -> List[int]:
    """Return PAGE_W * PAGE_H palette indices (0 = transparent, 1..15 = CLUT)."""
    src_w, src_h, src = read_png(ATLAS_DIR / ("%s_atlas.png" % name))
    if src_w != cols * cell_w or src_h != rows * cell_h:
        raise ValueError(
            "%s atlas is %dx%d, expected %dx%d (%dx%d cells of %dx%d)"
            % (name, src_w, src_h, cols * cell_w, rows * cell_h,
               cols, rows, cell_w, cell_h)
        )
    page: List[object] = [-1] * (PAGE_W * PAGE_H)
    for row in range(rows):
        for col in range(cols):
            sx0 = col * cell_w
            sy0 = row * cell_h
            cell = [
                src[(sy0 + y) * src_w + sx0:(sy0 + y) * src_w + sx0 + cell_w]
                for y in range(cell_h)
            ]
            flat = [rgb for line in cell for rgb in line]
            resized = nearest_resize(flat, cell_w, cell_h, cell_w, cell_h)
            ox = col * cell_w
            oy = row * cell_h
            for y in range(cell_h):
                dst = (oy + y) * PAGE_W + ox
                for x in range(cell_w):
                    rgb = resized[y * cell_w + x]
                    # Mark transparent texels with a sentinel -1 until the CLUT
                    # is built; 0 is a valid opaque CLUT candidate for an
                    # opaque (non-chroma-key) environment atlas.
                    page[dst + x] = -1 if (chroma and is_chroma_magenta(rgb)) else rgb
    return page


# ---------------------------------------------------------------------------
# Deterministic 15-colour 5-bit BGR CLUT quantizer (median cut)
# ---------------------------------------------------------------------------

def clut_word(rgb5: RGB5) -> int:
    r, g, b = rgb5
    return r | (g << 5) | (b << 10)


def rgb_to_rgb5(rgb: RGB) -> RGB5:
    return rgb[0] >> 3, rgb[1] >> 3, rgb[2] >> 3


def color_distance(a: RGB5, b: RGB5) -> int:
    """Perceptually weighted squared distance in 5-bit RGB space."""
    dr = (a[0] - b[0]) * 30
    dg = (a[1] - b[1]) * 59
    db = (a[2] - b[2]) * 11
    return dr * dr + dg * dg + db * db


def build_clut(page: Sequence[object]) -> List[RGB5]:
    """Median-cut the opaque 5-bit colours into at most OPAQUE_COLORS entries."""
    counts: Dict[RGB5, int] = {}
    for item in page:
        if item == -1:
            continue
        c5 = rgb_to_rgb5(item)        # type: ignore[arg-type]
        counts[c5] = counts.get(c5, 0) + 1
    if not counts:
        return [(1, 1, 1)] + [(1, 1, 2)] * (CLUT_COUNT - 2)

    buckets: List[List[Tuple[RGB5, int]]] = [[
        (c5, n) for c5, n in sorted(counts.items(), key=lambda kv: clut_word(kv[0]))
    ]]
    while len(buckets) < OPAQUE_COLORS:
        best_index = -1
        best_score = 0
        best_channel = 0
        for i, bucket in enumerate(buckets):
            if len(bucket) < 2:
                continue
            weight = sum(n for _, n in bucket)
            for ch in range(3):
                lows = [c[ch] for c, _ in bucket]
                lo, hi = min(lows), max(lows)
                if lo == hi:
                    continue
                # Split on the weighted median of the widest/luma-variant axis.
                span = hi - lo
                score = (span * span * weight * (3 if ch == 1 else 2))
                if score > best_score:
                    best_score = score
                    best_index = i
                    best_channel = ch
        if best_index < 0:
            break
        bucket = sorted(buckets[best_index], key=lambda kv: kv[0][best_channel])
        half = sum(n for _, n in bucket)
        split = 0
        acc = 0
        while split < len(bucket) - 1 and acc * 2 < half:
            acc += bucket[split][1]
            split += 1
        # Keep identical colours together on one side of the cut.
        while (split < len(bucket) - 1 and
               bucket[split][0][best_channel] ==
               bucket[split - 1][0][best_channel]):
            split += 1
        left = bucket[:split]
        right = bucket[split:]
        if not left or not right:
            break
        buckets[best_index:best_index + 1] = [left, right]

    palette: List[RGB5] = []
    for bucket in buckets:
        r = sum(c[0] * n for c, n in bucket) // sum(n for _, n in bucket)
        g = sum(c[1] * n for c, n in bucket) // sum(n for _, n in bucket)
        b = sum(c[2] * n for c, n in bucket) // sum(n for _, n in bucket)
        # Index 0 is transparent 0x0000: keep every opaque entry non-zero.
        entry = (max(1, r), max(1, g), max(1, b))
        if entry not in palette:
            palette.append(entry)
    while len(palette) < OPAQUE_COLORS:
        # Pad with dark ink/steel steps so the CLUT is always 16 entries.
        candidate = (1 + len(palette) // 5, 1 + len(palette) // 6,
                     2 + len(palette) // 4)
        if candidate not in palette:
            palette.append(candidate)
        else:
            palette.append((min(31, candidate[0] + 1), candidate[1], candidate[2]))
    palette.sort(key=clut_word)
    return [(0, 0, 0)] + palette[:OPAQUE_COLORS]


def quantize_page(page: List[object]) -> Tuple[List[RGB5], List[int]]:
    palette = build_clut(page)
    cache: Dict[RGB, int] = {}
    indices: List[int] = []
    for item in page:
        if item == -1:
            indices.append(0)
            continue
        rgb: RGB = item        # type: ignore[assignment]
        idx = cache.get(rgb)
        if idx is None:
            c5 = rgb_to_rgb5(rgb)
            idx = 1 + min(
                range(OPAQUE_COLORS),
                key=lambda i: color_distance(c5, palette[i + 1])
            )
            cache[rgb] = idx
        indices.append(idx)
    return palette, indices


def pack_4bit_words(indices: Sequence[int]) -> List[int]:
    """Four horizontal 4-bit texels per 16-bit VRAM word (low nibble = left)."""
    assert len(indices) == PAGE_W * PAGE_H
    return [
        (indices[y * PAGE_W + x] |
         (indices[y * PAGE_W + x + 1] << 4) |
         (indices[y * PAGE_W + x + 2] << 8) |
         (indices[y * PAGE_W + x + 3] << 12))
        for y in range(PAGE_H)
        for x in range(0, PAGE_W, 4)
    ]


# ---------------------------------------------------------------------------
# C header + quantized preview output
# ---------------------------------------------------------------------------

def write_header(
    name: str, palette: Sequence[RGB5], words: Sequence[int],
    cols: int, rows: int, cell_w: int, cell_h: int, vram_x: int,
    defines: Sequence[str]
) -> Path:
    upper = name.upper()
    height = rows * cell_h
    lines = [
        "/* Generated by tools/build_atlases.py from assets/atlases/%s_atlas.png." % name,
        " * Do not edit by hand.",
        " *",
        " * %dx%d 4-bit indexed atlas (%dx%d cells of %dx%d pixels) uploaded into"
        % (PAGE_W, PAGE_H, cols, rows, cell_w, cell_h),
        " * a 256x256 VRAM page at word x=%d, y=0 (tp=0), with a 16-colour CLUT" % vram_x,
        " * at word x=%d, y=256.  Index 0 is transparent 0x0000; the other 15" % vram_x,
        " * entries are 15-bit BGR values quantized from the master sheet.",
        " */",
        "#ifndef ALDERICH_%s_ATLAS_H" % upper,
        "#define ALDERICH_%s_ATLAS_H" % upper,
        "",
        "#include <stdint.h>",
        "",
        "#define ALD_%s_ATLAS_W %d" % (upper, PAGE_W),
        "#define ALD_%s_ATLAS_H %d" % (upper, height),
        "#define ALD_%s_CELL_W %d" % (upper, cell_w),
        "#define ALD_%s_CELL_H %d" % (upper, cell_h),
        "#define ALD_%s_COLS %d" % (upper, cols),
        "#define ALD_%s_ROWS %d" % (upper, rows),
        "#define ALD_%s_CLUT_COUNT %d" % (upper, CLUT_COUNT),
        "#define ALD_%s_WORDS %d" % (upper, len(words)),
        "#define ALD_%s_VRAM_X %d" % (upper, vram_x),
        "#define ALD_%s_VRAM_Y 0" % upper,
        "#define ALD_%s_CLUT_X %d" % (upper, vram_x),
        "#define ALD_%s_CLUT_Y 256" % upper,
        "",
    ]
    for define in defines:
        lines.append("#define ALD_%s_%s" % (upper, define))
    lines.extend([
        "",
        "#define ALD_%s_CELL_U(col) ((col) * ALD_%s_CELL_W)" % (upper, upper),
        "#define ALD_%s_CELL_V(row) ((row) * ALD_%s_CELL_H)" % (upper, upper),
        "#define ALD_%s_U1(col) (ALD_%s_CELL_U(col) + ALD_%s_CELL_W - 1)"
        % (upper, upper, upper),
        "#define ALD_%s_V1(row) (ALD_%s_CELL_V(row) + ALD_%s_CELL_H - 1)"
        % (upper, upper, upper),
        "",
        "static const uint16_t ald_%s_clut[ALD_%s_CLUT_COUNT] = {" % (name, upper),
        "    " + ", ".join("0x%04x" % clut_word(c) for c in palette),
        "};",
        "",
        "static const uint16_t ald_%s_atlas[ALD_%s_WORDS] = {" % (name, upper),
    ])
    for row in range(0, len(words), 16):
        lines.append("    " + ", ".join("0x%04x" % w for w in words[row:row + 16]) + ",")
    lines.extend(["};", "", "#endif /* ALDERICH_%s_ATLAS_H */" % upper, ""])
    path = HEADER_DIR / ("%s_atlas.h" % name)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("\n".join(lines), encoding="ascii")
    return path


def write_preview(
    path: Path, palette: Sequence[RGB5], indices: Sequence[int],
    cols: int, rows: int, cell_w: int, cell_h: int, scale: int = 4
) -> None:
    """Nearest-neighbour RGBA PNG with a dark checker behind index 0."""
    w = PAGE_W * scale
    h = (rows * cell_h) * scale
    rgb = list(palette)
    out_rows: List[bytes] = []
    for y in range(h):
        ay = y // scale
        row = bytearray([0])
        for x in range(w):
            ax = x // scale
            idx = indices[ay * PAGE_W + ax]
            if idx == 0:
                checker = ((ax // 8) + (ay // 8)) & 1
                r, g, b = (2, 2, 4) if checker else (3, 4, 6)
            else:
                r, g, b = rgb[idx]
            # Subtle cell divider so the exact animation grid is inspectable.
            if x % (cell_w * scale) == 0 or y % (cell_h * scale) == 0:
                r = min(31, r + 2)
                g = min(31, g + 2)
                b = min(31, b + 3)
            row.extend((r << 3, g << 3, b << 3, 255))
        out_rows.append(bytes(row))
    ihdr = struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0)
    png = (b"\x89PNG\r\n\x1a\n" +
           png_chunk(b"IHDR", ihdr) +
           png_chunk(b"IDAT", zlib.compress(b"".join(out_rows), 9)) +
           png_chunk(b"IEND", b""))
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(png)


def check_vram_budget() -> Tuple[int, int]:
    framebuffers = 320 * 240 * 2
    font = 64 * 256                     # FntLoad(960, 0)
    atlases = len(SPECS) * (PAGE_W // 4) * PAGE_H
    cluts = len(SPECS) * CLUT_COUNT
    used = framebuffers + font + atlases + cluts
    total = 1024 * 512                  # 1 MiB of 16-bit VRAM words
    assert used < total, "PS1 VRAM overflow: %d >= %d words" % (used, total)
    return used, total


def build_one(name: str) -> None:
    cols, rows, cell_w, cell_h, chroma, vram_x, defines = SPECS[name]
    page = slice_atlas(name, cols, rows, cell_w, cell_h, chroma)
    palette, indices = quantize_page(page)
    words = pack_4bit_words(indices)
    header = write_header(
        name, palette, words, cols, rows, cell_w, cell_h, vram_x, defines
    )
    preview = PREVIEW_DIR / ("quantized_%s.png" % name)
    write_preview(preview, palette, indices, cols, rows, cell_w, cell_h)
    if name == "hero":
        (PREVIEW_DIR / "preview_hero_atlas.png").write_bytes(preview.read_bytes())
    digest = hashlib.sha256(struct.pack("<%dH" % len(words), *words)).hexdigest()
    used, total = check_vram_budget()
    opaque = sum(1 for i in indices if i != 0)
    print("%-12s %3dx%3d %dx%d cells, %5d words, %5d opaque texels, "
          "%2d CLUT colours, VRAM x=%d, sha256=%s"
          % (name, cols, rows, cell_w, cell_h, len(words), opaque,
             len(palette) - 1, vram_x, digest[:16]))
    print("             wrote %s and %s" % (header, preview))
    print("             VRAM budget: %d / %d words (%d KiB / 1024 KiB)"
          % (used, total, used * 2 // 1024))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--only", choices=sorted(SPECS))
    args = parser.parse_args()
    for name in sorted(SPECS):
        if args.only and args.only != name:
            continue
        build_one(name)


if __name__ == "__main__":
    main()
