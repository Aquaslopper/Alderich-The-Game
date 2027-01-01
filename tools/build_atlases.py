#!/usr/bin/env python3
"""Build-time chroma-key, margin trim, aspect-fit + PS1 4-bit CLUT quantizer.

Inputs (committed AI-generated master sprite sheets in assets/atlases/):
  hero_atlas.png        4x4 cells of 64x64   (#FF00FF chroma key)
  enemy_atlas.png       4x3 cells of 64x64   (#FF00FF chroma key)
  environment_atlas.png 4x4 cells of 64x64   (opaque, no chroma key)
  fx_atlas.png          4x2 cells of 64x64   (#FF00FF chroma key)
  ui_atlas.png          2x2 cells of 128x64  (#FF00FF chroma key)

The two character sheets are repacked into doubled-height, higher-resolution
frames that use the unused right half of PS1 VRAM (word x = 512..959):

  hero   64x128 pixels per frame -> 4x2 = 8 frames per 256x256 page
         hero_page_a (north + south rows), hero_page_b (east + combat rows)
  enemy  80x128 pixels per frame -> 3x2 = 6 frames per 256x256 page
         enemy_page_a (front row + the first two attack poses),
         enemy_page_b (the rest of the attack row + the death row)

For every master sheet this tool:
  1. Slices the sheet on its exact row/column grid.
  2. Keys out #FF00FF *and* the pink anti-aliased fringe: a texel is
     transparent (palette index 0 == VRAM word 0x0000) when
     R > 190 and G < 70 and B > 190, or when R > G + 35 and B > G + 35.
  3. Clamps the pink tint that survives on kept pixels touching a transparent
     neighbour (R and B pulled back to G + 12), so no magenta halo remains.
  4. Characters: trims the empty margins off every frame, then scales the
     trimmed artwork PROPORTIONALLY (one scale factor for the whole sheet, so
     the character never changes size between poses) into the frame with
     Image.NEAREST semantics, centred horizontally and standing on the bottom
     row.  Flat sheets (environment, fx, ui) are copied 1:1.
  5. Quantizes all pages of one sheet together into a single 15-colour 15-bit
     BGR CLUT (median cut in 5-bit RGB weighted by perceptual luma).  Entry 0
     is reserved for transparent 0x0000 and no opaque entry equals 0x0000, so
     the pages of a sheet never colour-shift between animation frames.
  6. Packs 4x 4-bit texels per 16-bit VRAM word (low nibble = leftmost texel)
     and writes src/generated/<name>_atlas.h with page/CLUT coordinates, frame
     tables (page, u, v, billboard pivot) and cell layout macros ready for
     LoadImage().
  7. Writes 4x nearest-neighbour quantized preview PNGs to
     assets/quantized_<name>.png (multi-page sheets are stacked vertically)
     plus assets/preview_hero_atlas.png, so the exact in-game PS1 palette and
     framing are visible in the PR.

VRAM map (16-bit words; 1024 x 512 = 1 MiB total):
  framebuffers   x=0..319,    y=0..479     (two 320x240 NTSC buffers)
  16-bit tex      x=320..511, y=256..319   (procedural stone/iron/cloth)
  BIOS font      x=960..1023, y=0..255     (FntLoad(960, 0))
  environment    x=512..575,  y=0..255     (64 words x 256 lines, tp=0)
  fx atlas       x=576..639,  y=0..255
  ui atlas       x=640..703,  y=0..255
  hero page a    x=704..767,  y=0..255
  hero page b    x=768..831,  y=0..255
  enemy page a   x=832..895,  y=0..255
  enemy page b   x=896..959,  y=0..255
  CLUTs          x=512,576,640,704,832, y=256 (16 words each)

Total = 153600 (framebuffers) + 16384 (font) + 12288 (16-bit textures)
      + 7*16384 (atlas pages) + 80 (CLUTs) = 297,056 words = 594,112 bytes,
comfortably inside PS1's 1 MiB VRAM, and the whole right half x >= 512 is
used for texture pages only.
"""

from __future__ import annotations

import argparse
import hashlib
import struct
import zlib
from pathlib import Path
from typing import Dict, List, Optional, Sequence, Tuple

ROOT = Path(__file__).resolve().parent.parent
ATLAS_DIR = ROOT / "assets" / "atlases"
HEADER_DIR = ROOT / "src" / "generated"
PREVIEW_DIR = ROOT / "assets"

PAGE_W = 256
PAGE_H = 256
PAGE_WORDS_W = PAGE_W // 4          # 4-bit texels packed 4 per VRAM word
CLUT_COUNT = 16
OPAQUE_COLORS = 15                  # index 0 is reserved for transparent 0x0000

# Chroma-key / fringe thresholds (see step 2 and 3 in the module docstring).
PINK_DOMINANCE = 35                 # R > G + 35 and B > G + 35  -> transparent
FRINGE_TINT = 12                    # R > G + 12 and B > G + 12  -> clamp to G+12

RGB = Tuple[int, int, int]
RGB5 = Tuple[int, int, int]

# name -> spec
#   src    : (cols, rows, cell_w, cell_h) grid inside the master PNG
#   cell   : (w, h) size of one frame inside the VRAM page
#   chroma : True when the sheet is #FF00FF keyed
#   layout : "grid"   -> frames keep their source grid on one page
#            "frames" -> frames are packed sequentially over several pages
#   vram_x : word x of page 0 (page n sits at vram_x + n * 64)
#   defines: semantic frame names emitted into the header
ATLASES: Dict[str, dict] = {
    "hero": dict(
        src=(4, 4, 64, 64),
        cell=(64, 128),
        chroma=True,
        layout="frames",
        vram_x=704,
        defines=(
            "DIR_NORTH 0", "DIR_SOUTH 1", "DIR_EAST 2", "ROW_COMBAT 3",
            "COL_IDLE 0", "COL_WALK1 1", "COL_WALK2 2", "COL_WALK3 3",
            "COL_WINDUP 0", "COL_SLASH 1", "COL_GUARD 2", "COL_ROLL_HURT 3",
        ),
    ),
    "enemy": dict(
        src=(4, 3, 64, 64),
        cell=(80, 128),
        chroma=True,
        layout="frames",
        vram_x=832,
        defines=(
            "ROW_FRONT 0", "ROW_ATTACK 1", "ROW_DEATH 2",
            "COL_IDLE_FRONT 0", "COL_IDLE_BACK 1", "COL_IDLE_RIGHT 2",
            "COL_MARCH_RIGHT 3",
            "COL_WINDUP_A 0", "COL_WINDUP_B 1", "COL_SLAM 2", "COL_RECOVER 3",
            "COL_HURT 0", "COL_CRUMBLE_A 1", "COL_CRUMBLE_B 2",
            "COL_COLLAPSE 3",
        ),
    ),
    "environment": dict(
        src=(4, 4, 64, 64),
        cell=(64, 64),
        chroma=False,
        layout="grid",
        vram_x=512,
        defines=(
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
    "fx": dict(
        src=(4, 2, 64, 64),
        cell=(64, 64),
        chroma=True,
        layout="grid",
        vram_x=576,
        # The flame/spark billboards sample each frame's opaque artwork rect so
        # the sprites fill their quads instead of the padded 64x64 cell.
        content_rects=True,
        defines=(
            "ROW_FLAME 0", "ROW_ACTION 1",
            "COL_FLAME0 0", "COL_FLAME1 1", "COL_FLAME2 2", "COL_FLAME3 3",
            "COL_SLASH0 0", "COL_SLASH1 1", "COL_HIT_SPARK 2", "COL_MIST 3",
        ),
    ),
    "ui": dict(
        src=(2, 2, 128, 64),
        cell=(128, 64),
        chroma=True,
        layout="grid",
        vram_x=640,
        defines=(
            "COL_LEFT_CAP 0", "COL_RIGHT_CAP 1",
            "CELL_DIVIDER_ROW 1", "CELL_DIVIDER_COL 0",
            "CELL_BOSS_ROW 1", "CELL_BOSS_COL 1",
        ),
        # HUD pieces are crop windows of a cell, NOT the whole cell: a 128x64
        # cell forced into a 16x16 health-bar cap shrinks the gothic spire to a
        # smudge.  "content" is the opaque artwork box, "square_start"/"square_end"
        # take the square ornamental end of the box (the cap spire/keep).
        pieces=(
            ("CAP_LEFT", 0, 0, "square_start"),
            ("CAP_RIGHT", 0, 1, "square_end"),
            ("DIVIDER", 1, 0, "content"),
            ("BOSS", 1, 1, "content"),
        ),
    ),
}

PAGE_LETTERS = "abcdefgh"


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
# Chroma key, fringe clean-up, nearest-neighbour resample
# ---------------------------------------------------------------------------

def is_chroma_magenta(rgb: RGB) -> bool:
    """#FF00FF itself plus its pink anti-aliased fringe.

    R > 190 and G < 70 and B > 190 is the key colour; the wider
    R > G + 35 and B > G + 35 test also catches the purple halo the AI sheets
    leave around every silhouette.  Crimson cloth (low B), amber flame (high G,
    low B) and grey mist/silver (near-neutral RGB) never match.
    """
    r, g, b = rgb
    return ((r > 190 and g < 70 and b > 190) or
            (r > g + PINK_DOMINANCE and b > g + PINK_DOMINANCE))


def clamp_pink_fringe(rgb: RGB) -> RGB:
    """Pull the magenta component of a border pixel back toward its green.

    Only applied to kept texels that touch a transparent neighbour: it removes
    the last pink rim without touching interior cloth, steel or flame colours.
    """
    r, g, b = rgb
    if r - g <= FRINGE_TINT or b - g <= FRINGE_TINT:
        return rgb
    cap = g + FRINGE_TINT
    return (min(r, cap), g, min(b, cap))


def key_cell(
    pixels: Sequence[RGB], cell_w: int, cell_h: int, chroma: bool
) -> List[Optional[RGB]]:
    """Return one cell as RGB texels, or None where the chroma key shows."""
    if not chroma:
        return list(pixels)
    mask = [is_chroma_magenta(rgb) for rgb in pixels]
    out: List[Optional[RGB]] = [None] * (cell_w * cell_h)
    for y in range(cell_h):
        for x in range(cell_w):
            index = y * cell_w + x
            if mask[index]:
                continue
            rgb = pixels[index]
            # Border pixels (any of the 8 neighbours transparent) lose the pink
            # tint the generator bled into the silhouette.
            border = False
            for dy in (-1, 0, 1):
                ny = y + dy
                if ny < 0 or ny >= cell_h:
                    continue
                for dx in (-1, 0, 1):
                    nx = x + dx
                    if nx < 0 or nx >= cell_w:
                        continue
                    if mask[ny * cell_w + nx]:
                        border = True
                        break
                if border:
                    break
            out[index] = clamp_pink_fringe(rgb) if border else rgb
    return out


def content_box(cell: Sequence[Optional[RGB]], cell_w: int, cell_h: int):
    """Tight bounding box of the opaque texels of a cell, or None if empty."""
    x0 = cell_w
    y0 = cell_h
    x1 = -1
    y1 = -1
    for y in range(cell_h):
        row = y * cell_w
        for x in range(cell_w):
            if cell[row + x] is None:
                continue
            if x < x0:
                x0 = x
            if x > x1:
                x1 = x
            if y < y0:
                y0 = y
            if y > y1:
                y1 = y
    if x1 < 0:
        return None
    return (x0, y0, x1, y1)


def place_frame(
    cell: Sequence[Optional[RGB]], cell_w: int, cell_h: int,
    box: Tuple[int, int, int, int], scale_q12: int,
    out_w: int, out_h: int,
) -> Tuple[List[Optional[RGB]], Tuple[int, int, int, int]]:
    """Aspect-fit one trimmed frame into the output cell, feet on the bottom.

    The trimmed box is scaled by the sheet-wide factor with nearest-neighbour
    sampling, centred horizontally and bottom-aligned, so the character's feet
    always sit on the frame's last row.
    """
    x0, y0, x1, y1 = box
    bw = x1 - x0 + 1
    bh = y1 - y0 + 1
    dw = max(1, (bw * scale_q12) >> 12)
    dh = max(1, (bh * scale_q12) >> 12)
    if dw > out_w:
        dw = out_w
    if dh > out_h:
        dh = out_h
    ox = (out_w - dw) // 2
    oy = out_h - dh
    canvas: List[Optional[RGB]] = [None] * (out_w * out_h)
    for y in range(dh):
        sy = y0 + (y * bh) // dh
        src_row = sy * cell_w
        dst_row = (oy + y) * out_w + ox
        for x in range(dw):
            sx = x0 + (x * bw) // dw
            canvas[dst_row + x] = cell[src_row + sx]
    return canvas, (ox, oy, ox + dw - 1, oy + dh - 1)


# ---------------------------------------------------------------------------
# Sheet assembly
# ---------------------------------------------------------------------------

class Sheet:
    """All pages of one master sheet, before quantization."""

    def __init__(self, name: str, spec: dict) -> None:
        self.name = name
        self.spec = spec
        cols, rows, cell_w, cell_h = spec["src"]
        self.cols = cols
        self.rows = rows
        self.src_cell_w = cell_w
        self.src_cell_h = cell_h
        self.cell_w, self.cell_h = spec["cell"]
        self.chroma = spec["chroma"]
        self.layout = spec["layout"]
        self.vram_x = spec["vram_x"]
        self.frames = cols * rows
        self.pages: List[List[Optional[RGB]]] = []
        self.frame_page = [0] * self.frames
        self.frame_u = [0] * self.frames
        self.frame_v = [0] * self.frames
        # Opaque artwork rect of every frame, in page texel coordinates.
        self.frame_content = [(0, 0, self.cell_w - 1, self.cell_h - 1)] * self.frames
        # Named crop windows (HUD pieces) -> (name, u0, v0, u1, v1).
        self.pieces: List[Tuple[str, int, int, int, int]] = []
        # Roll pivots: 0..128 of the content box (128 == full width/height).
        self.pivot_x = [0] * self.frames     # from the content box left edge
        self.pivot_y = [0] * self.frames     # above the content box bottom row
        self.content = (0, 0, self.cell_w - 1, self.cell_h - 1)
        self.scale_q12 = 1 << 12

    # -- geometry ---------------------------------------------------------
    def page_grid(self) -> Tuple[int, int, int, int]:
        page_cols = PAGE_W // self.cell_w
        page_rows = PAGE_H // self.cell_h
        per_page = page_cols * page_rows
        pages = (self.frames + per_page - 1) // per_page
        return page_cols, page_rows, per_page, pages

    def blank_page(self) -> List[Optional[RGB]]:
        return [None] * (PAGE_W * PAGE_H)

    # -- build ------------------------------------------------------------
    def load(self) -> None:
        src_w, src_h, src = read_png(ATLAS_DIR / ("%s_atlas.png" % self.name))
        if (src_w != self.cols * self.src_cell_w or
                src_h != self.rows * self.src_cell_h):
            raise ValueError(
                "%s atlas is %dx%d, expected %dx%d (%dx%d cells of %dx%d)"
                % (self.name, src_w, src_h,
                   self.cols * self.src_cell_w, self.rows * self.src_cell_h,
                   self.cols, self.rows, self.src_cell_w, self.src_cell_h)
            )
        cells: List[List[Optional[RGB]]] = []
        boxes: List[Optional[Tuple[int, int, int, int]]] = []
        for row in range(self.rows):
            for col in range(self.cols):
                sx0 = col * self.src_cell_w
                sy0 = row * self.src_cell_h
                raw: List[RGB] = []
                for y in range(self.src_cell_h):
                    base = (sy0 + y) * src_w + sx0
                    raw.extend(src[base:base + self.src_cell_w])
                cell = key_cell(raw, self.src_cell_w, self.src_cell_h, self.chroma)
                cells.append(cell)
                boxes.append(content_box(cell, self.src_cell_w, self.src_cell_h))
        if self.layout == "frames":
            self.pack_frames(cells, boxes)
        else:
            self.pack_grid(cells)
        self.build_pieces()

    def build_pieces(self) -> None:
        """Resolve the named HUD crop windows of this sheet."""
        for name, row, col, mode in self.spec.get("pieces", ()):
            u0, v0, u1, v1 = self.frame_content[row * self.cols + col]
            if mode == "square_start":
                u1 = min(u1, u0 + (v1 - v0))
            elif mode == "square_end":
                u0 = max(u0, u1 - (v1 - v0))
            elif mode != "content":
                raise ValueError("%s: unknown piece mode %r"
                                 % (self.name, mode))
            self.pieces.append((name, u0, v0, u1, v1))

    def pack_grid(self, cells: Sequence[Sequence[Optional[RGB]]]) -> None:
        """Flat sheets keep their source grid on a single page, copied 1:1."""
        if self.cell_w != self.src_cell_w or self.cell_h != self.src_cell_h:
            raise ValueError("%s: grid layout needs cell == source cell"
                             % self.name)
        page = self.blank_page()
        for row in range(self.rows):
            for col in range(self.cols):
                index = row * self.cols + col
                ox = col * self.cell_w
                oy = row * self.cell_h
                self.frame_page[index] = 0
                self.frame_u[index] = ox
                self.frame_v[index] = oy
                box = content_box(cells[index], self.cell_w, self.cell_h)
                if box is None:
                    box = (0, 0, self.cell_w - 1, self.cell_h - 1)
                self.frame_content[index] = (
                    ox + box[0], oy + box[1], ox + box[2], oy + box[3]
                )
                for y in range(self.cell_h):
                    src_row = y * self.cell_w
                    dst_row = (oy + y) * PAGE_W + ox
                    for x in range(self.cell_w):
                        page[dst_row + x] = cells[index][src_row + x]
        self.pages = [page]
        self.content = (0, 0, self.cell_w - 1, self.cell_h - 1)

    def pack_frames(
        self, cells: Sequence[Sequence[Optional[RGB]]],
        boxes: Sequence[Optional[Tuple[int, int, int, int]]],
    ) -> None:
        """Trim, aspect-fit and pack the frames over as many pages as needed."""
        union = None
        for box in boxes:
            if box is None:
                continue
            if union is None:
                union = list(box)
            else:
                union[0] = min(union[0], box[0])
                union[1] = min(union[1], box[1])
                union[2] = max(union[2], box[2])
                union[3] = max(union[3], box[3])
        if union is None:
            raise ValueError("%s: every frame is empty after chroma key"
                             % self.name)
        union_w = union[2] - union[0] + 1
        union_h = union[3] - union[1] + 1
        # One scale for the whole sheet: min fit over the union box, so the
        # character keeps a constant size across every pose and direction.
        scale = min((self.cell_w << 12) // union_w,
                    (self.cell_h << 12) // union_h)
        if scale <= 0:
            raise ValueError("%s: empty union box" % self.name)
        self.scale_q12 = scale

        page_cols, _page_rows, per_page, pages = self.page_grid()
        self.pages = [self.blank_page() for _ in range(pages)]
        placed: List[Tuple[int, int, int, int]] = []
        for index, cell in enumerate(cells):
            box = boxes[index]
            if box is None:
                placed.append((self.cell_w // 2, self.cell_h - 1,
                               self.cell_w // 2, self.cell_h - 1))
                continue
            canvas, rect = place_frame(
                cell, self.src_cell_w, self.src_cell_h, box, scale,
                self.cell_w, self.cell_h
            )
            placed.append(rect)
            slot = index % per_page
            page = index // per_page
            ox = (slot % page_cols) * self.cell_w
            oy = (slot // page_cols) * self.cell_h
            self.frame_page[index] = page
            self.frame_u[index] = ox
            self.frame_v[index] = oy
            self.frame_content[index] = (
                ox + rect[0], oy + rect[1], ox + rect[2], oy + rect[3]
            )
            target = self.pages[page]
            for y in range(self.cell_h):
                src_row = y * self.cell_w
                dst_row = (oy + y) * PAGE_W + ox
                for x in range(self.cell_w):
                    target[dst_row + x] = canvas[src_row + x]

        content = None
        for rect in placed:
            if content is None:
                content = list(rect)
            else:
                content[0] = min(content[0], rect[0])
                content[1] = min(content[1], rect[1])
                content[2] = max(content[2], rect[2])
                content[3] = max(content[3], rect[3])
        self.content = (content[0], content[1], content[2], content[3])
        content_w = content[2] - content[0]
        content_h = content[3] - content[1]
        for index, rect in enumerate(placed):
            # Pivot = centre of this frame's own artwork, as a 7-bit fraction
            # (128 == full width/height) of the shared content box, x from its
            # left edge and y above its bottom row.  The renderer rotates the
            # dodge roll around it, so the somersault tumbles about the
            # character's mass instead of the empty headroom above it.  Texel
            # centres sit at +0.5, hence the doubled integer arithmetic.
            self.pivot_x[index] = clamp_fraction(
                ((rect[0] + rect[2] - 2 * content[0]) << 7) //
                max(1, 2 * content_w)
            )
            self.pivot_y[index] = clamp_fraction(
                ((2 * content[3] - rect[1] - rect[3]) << 7) //
                max(1, 2 * content_h)
            )


PIVOT_ONE = 1 << 7                  # 128 == 100% of the content box


def clamp_fraction(value: int) -> int:
    if value < 0:
        return 0
    if value > PIVOT_ONE:
        return PIVOT_ONE
    return value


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


def build_clut(pages: Sequence[Sequence[Optional[RGB]]]) -> List[RGB5]:
    """Median-cut the opaque 5-bit colours of every page into 15 entries."""
    counts: Dict[RGB5, int] = {}
    for page in pages:
        for item in page:
            if item is None:
                continue
            c5 = rgb_to_rgb5(item)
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


def quantize_page(
    page: Sequence[Optional[RGB]], palette: Sequence[RGB5]
) -> List[int]:
    cache: Dict[RGB, int] = {}
    indices: List[int] = []
    for item in page:
        if item is None:
            indices.append(0)
            continue
        idx = cache.get(item)
        if idx is None:
            c5 = rgb_to_rgb5(item)
            idx = 1 + min(
                range(OPAQUE_COLORS),
                key=lambda i: color_distance(c5, palette[i + 1])
            )
            cache[item] = idx
        indices.append(idx)
    return indices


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
    sheet: Sheet, palette: Sequence[RGB5], page_words: Sequence[Sequence[int]],
    defines: Sequence[str]
) -> Path:
    name = sheet.name
    upper = name.upper()
    cell_w = sheet.cell_w
    cell_h = sheet.cell_h
    pages = len(page_words)
    content = sheet.content
    lines = [
        "/* Generated by tools/build_atlases.py from assets/atlases/%s_atlas.png."
        % name,
        " * Do not edit by hand.",
        " *",
        " * %d page(s) of %dx%d 4-bit indexed VRAM, %dx%d pixels per frame."
        % (pages, PAGE_W, PAGE_H, cell_w, cell_h),
        " * Page n is uploaded at word x=%d + n*%d, y=0 (tp=0), sharing one"
        % (sheet.vram_x, PAGE_WORDS_W),
        " * 16-colour CLUT at word x=%d, y=256.  Index 0 is transparent"
        % sheet.vram_x,
        " * 0x0000; the other 15 entries are 15-bit BGR values quantized from"
        " the master sheet.",
        " */",
        "#ifndef ALDERICH_%s_ATLAS_H" % upper,
        "#define ALDERICH_%s_ATLAS_H" % upper,
        "",
        "#include <stdint.h>",
        "",
        "#define ALD_%s_ATLAS_W %d" % (upper, PAGE_W),
        "#define ALD_%s_ATLAS_H %d" % (upper, PAGE_H),
        "#define ALD_%s_CELL_W %d" % (upper, cell_w),
        "#define ALD_%s_CELL_H %d" % (upper, cell_h),
        "#define ALD_%s_COLS %d" % (upper, sheet.cols),
        "#define ALD_%s_ROWS %d" % (upper, sheet.rows),
        "#define ALD_%s_FRAMES %d" % (upper, sheet.frames),
        "#define ALD_%s_CLUT_COUNT %d" % (upper, CLUT_COUNT),
        "#define ALD_%s_VRAM_X %d" % (upper, sheet.vram_x),
        "#define ALD_%s_VRAM_Y 0" % upper,
        "#define ALD_%s_CLUT_X %d" % (upper, sheet.vram_x),
        "#define ALD_%s_CLUT_Y 256" % upper,
        "#define ALD_%s_PAGE_STRIDE %d" % (upper, PAGE_WORDS_W),
        "",
    ]
    if sheet.layout == "frames":
        page_cols, page_rows, per_page, page_count = sheet.page_grid()
        lines.extend([
            "#define ALD_%s_PAGES %d" % (upper, page_count),
            "#define ALD_%s_PAGE_COLS %d" % (upper, page_cols),
            "#define ALD_%s_PAGE_ROWS %d" % (upper, page_rows),
            "#define ALD_%s_FRAMES_PER_PAGE %d" % (upper, per_page),
            "",
            "/* Frame (row, col) -> index into the frame tables below. */",
            "#define ALD_%s_FRAME(row, col) ((row) * ALD_%s_COLS + (col))"
            % (upper, upper),
            "",
            "/* Union of every frame's trimmed artwork inside one %dx%d cell:"
            % (cell_w, cell_h),
            " * the billboard samples exactly this rect and stands it on the",
            " * frame's bottom row. */",
            "#define ALD_%s_CONTENT_U %d" % (upper, content[0]),
            "#define ALD_%s_CONTENT_V %d" % (upper, content[1]),
            "#define ALD_%s_CONTENT_W %d" % (upper, content[2] - content[0] + 1),
            "#define ALD_%s_CONTENT_H %d" % (upper, content[3] - content[1] + 1),
            "",
        ])
    else:
        lines.extend([
            "#define ALD_%s_PAGES 1" % upper,
            "",
        ])
    for define in defines:
        lines.append("#define ALD_%s_%s" % (upper, define))
    lines.extend([
        "",
        "#define ALD_%s_CELL_U(col) ((col) * ALD_%s_CELL_W)" % (upper, upper),
        "#define ALD_%s_CELL_V(row) ((row) * ALD_%s_CELL_H)" % (upper, upper),
    ])
    lines.extend([
        "#define ALD_%s_U1(col) (ALD_%s_CELL_U(col) + ALD_%s_CELL_W - 1)"
        % (upper, upper, upper),
        "#define ALD_%s_V1(row) (ALD_%s_CELL_V(row) + ALD_%s_CELL_H - 1)"
        % (upper, upper, upper),
        "",
    ])
    if sheet.spec.get("content_rects") and sheet.layout != "frames":
        lines.extend([
            "/* Opaque artwork rect of every frame, in page texels: sprites sample",
            " * exactly this window instead of the padded cell. */",
            "static const uint8_t ald_%s_frame_u0[ALD_%s_FRAMES] = {" % (name, upper),
            "    " + ", ".join("%d" % rect[0] for rect in sheet.frame_content) + ",",
            "};",
            "static const uint8_t ald_%s_frame_v0[ALD_%s_FRAMES] = {" % (name, upper),
            "    " + ", ".join("%d" % rect[1] for rect in sheet.frame_content) + ",",
            "};",
            "static const uint8_t ald_%s_frame_u1[ALD_%s_FRAMES] = {" % (name, upper),
            "    " + ", ".join("%d" % rect[2] for rect in sheet.frame_content) + ",",
            "};",
            "static const uint8_t ald_%s_frame_v1[ALD_%s_FRAMES] = {" % (name, upper),
            "    " + ", ".join("%d" % rect[3] for rect in sheet.frame_content) + ",",
            "};",
            "",
        ])
    if sheet.pieces:
        lines.append("#define ALD_%s_PIECE_COUNT %d" % (upper, len(sheet.pieces)))
        for index, piece in enumerate(sheet.pieces):
            lines.append("#define ALD_%s_PIECE_%s %d" % (upper, piece[0], index))
        lines.append("")
        for field, slot in (("u0", 1), ("v0", 2), ("u1", 3), ("v1", 4)):
            lines.append(
                "static const uint8_t ald_%s_piece_%s[ALD_%s_PIECE_COUNT] = {"
                % (name, field, upper)
            )
            lines.append(
                "    " + ", ".join("%d" % piece[slot] for piece in sheet.pieces) + ","
            )
            lines.append("};")
        lines.append("")

    if sheet.layout == "frames":
        lines.extend([
            "/* Per-frame page, texel origin and billboard pivot.  The pivot is",
            " * in 7-bit fractions of the content box (128 == 100%): x measured",
            " * from its left edge, y from its bottom row.  The renderer spins",
            " * the dodge roll around it. */",
            "static const uint8_t ald_%s_frame_page[ALD_%s_FRAMES] = {" % (name, upper),
            "    " + ", ".join("%d" % p for p in sheet.frame_page) + ",",
            "};",
            "static const uint8_t ald_%s_frame_u[ALD_%s_FRAMES] = {" % (name, upper),
            "    " + ", ".join("%d" % u for u in sheet.frame_u) + ",",
            "};",
            "static const uint8_t ald_%s_frame_v[ALD_%s_FRAMES] = {" % (name, upper),
            "    " + ", ".join("%d" % v for v in sheet.frame_v) + ",",
            "};",
            "static const uint8_t ald_%s_frame_pivot_x[ALD_%s_FRAMES] = {"
            % (name, upper),
            "    " + ", ".join("%d" % p for p in sheet.pivot_x) + ",",
            "};",
            "static const uint8_t ald_%s_frame_pivot_y[ALD_%s_FRAMES] = {"
            % (name, upper),
            "    " + ", ".join("%d" % p for p in sheet.pivot_y) + ",",
            "};",
            "",
        ])
    lines.extend([
        "static const uint16_t ald_%s_clut[ALD_%s_CLUT_COUNT] = {" % (name, upper),
        "    " + ", ".join("0x%04x" % clut_word(c) for c in palette),
        "};",
        "",
    ])
    if sheet.layout == "frames":
        for index, words in enumerate(page_words):
            array = "ald_%s_page_%s" % (name, PAGE_LETTERS[index])
            lines.append(
                "static const uint16_t %s[%d] = {"
                % (array, PAGE_WORDS_W * PAGE_H)
            )
            for row in range(0, len(words), 16):
                lines.append(
                    "    " + ", ".join("0x%04x" % w for w in words[row:row + 16]) + ","
                )
            lines.extend(["};", ""])
        names = ", ".join("ald_%s_page_%s" % (name, PAGE_LETTERS[index])
                          for index in range(len(page_words)))
        lines.extend([
            "static const uint16_t *const ald_%s_pages[ALD_%s_PAGES] = { %s };"
            % (name, upper, names),
            "",
        ])
    else:
        words = page_words[0]
        lines.append(
            "static const uint16_t ald_%s_atlas[%d] = {"
            % (name, PAGE_WORDS_W * PAGE_H)
        )
        for row in range(0, len(words), 16):
            lines.append(
                "    " + ", ".join("0x%04x" % w for w in words[row:row + 16]) + ","
            )
        lines.extend(["};", ""])
    lines.extend(["#endif /* ALDERICH_%s_ATLAS_H */" % upper, ""])
    path = HEADER_DIR / ("%s_atlas.h" % name)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("\n".join(lines), encoding="ascii")
    return path


def write_preview(
    path: Path, sheet: Sheet, palette: Sequence[RGB5],
    page_indices: Sequence[Sequence[int]], scale: int = 4
) -> None:
    """Nearest-neighbour RGBA PNG with a dark checker behind index 0.

    Multi-page sheets are stacked vertically (page 0 on top) so every frame of
    every page is inspectable in one image; only the lines a sheet really uses
    are drawn, so flat sheets do not carry an empty bottom half.
    """
    if sheet.layout == "frames":
        used_rows = (PAGE_H // sheet.cell_h) * sheet.cell_h
    else:
        used_rows = sheet.rows * sheet.cell_h
    pages = len(page_indices)
    w = PAGE_W * scale
    h = pages * used_rows * scale
    rgb = list(palette)
    out_rows: List[bytes] = []
    for y in range(h):
        page = y // (used_rows * scale)
        ay = (y // scale) % used_rows
        row = bytearray([0])
        indices = page_indices[page]
        for x in range(w):
            ax = x // scale
            idx = indices[ay * PAGE_W + ax]
            if idx == 0:
                checker = ((ax // 8) + (ay // 8)) & 1
                r, g, b = (2, 2, 4) if checker else (3, 4, 6)
            else:
                r, g, b = rgb[idx]
            # Subtle cell divider so the exact animation grid is inspectable.
            if x % (sheet.cell_w * scale) == 0 or y % (sheet.cell_h * scale) == 0:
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
    textures16 = 3 * (64 * 64) // 2     # procedural stone/iron/cloth pages
    pages = 0
    for spec in ATLASES.values():
        cols, rows = spec["src"][0], spec["src"][1]
        cell_w, cell_h = spec["cell"]
        frames = cols * rows
        if spec["layout"] == "frames":
            per_page = (PAGE_W // cell_w) * (PAGE_H // cell_h)
            pages += (frames + per_page - 1) // per_page
        else:
            pages += 1
    atlases = pages * PAGE_WORDS_W * PAGE_H
    cluts = len(ATLASES) * CLUT_COUNT
    used = framebuffers + font + textures16 + atlases + cluts
    total = 1024 * 512                  # 1 MiB of 16-bit VRAM words
    assert used < total, "PS1 VRAM overflow: %d >= %d words" % (used, total)
    return used, total


def build_one(name: str) -> None:
    spec = ATLASES[name]
    sheet = Sheet(name, spec)
    sheet.load()
    palette = build_clut(sheet.pages)
    page_indices = [quantize_page(page, palette) for page in sheet.pages]
    page_words = [pack_4bit_words(indices) for indices in page_indices]
    header = write_header(sheet, palette, page_words, spec["defines"])
    preview = PREVIEW_DIR / ("quantized_%s.png" % name)
    write_preview(preview, sheet, palette, page_indices)
    if name == "hero":
        (PREVIEW_DIR / "preview_hero_atlas.png").write_bytes(preview.read_bytes())

    digest = hashlib.sha256()
    for words in page_words:
        digest.update(struct.pack("<%dH" % len(words), *words))
    used, total = check_vram_budget()
    opaque = sum(1 for indices in page_indices for i in indices if i != 0)
    total_frames = len(page_indices) * (PAGE_W // sheet.cell_w) * (PAGE_H // sheet.cell_h)
    content = sheet.content
    print("%-12s %dx%d px frames, %d page(s) of %dx%d 4-bit, %5d words, "
          "%5d opaque texels, %2d CLUT colours"
          % (name, sheet.cell_w, sheet.cell_h, len(page_words), PAGE_W, PAGE_H,
             PAGE_WORDS_W * PAGE_H * len(page_words), opaque, len(palette) - 1))
    print("             frames packed: %d (%d frames/page cap), VRAM x=%d..%d, "
          "scale=%d/%d"
          % (sheet.frames, total_frames, sheet.vram_x,
             sheet.vram_x + (len(page_words) - 1) * PAGE_WORDS_W + PAGE_WORDS_W - 1,
             sheet.scale_q12, 1 << 12))
    print("             content box inside a cell: u=%d v=%d w=%d h=%d "
          "(feet on row %d)"
          % (content[0], content[1], content[2] - content[0] + 1,
             content[3] - content[1] + 1, sheet.cell_h - 1))
    print("             wrote %s and %s" % (header, preview))
    print("             VRAM budget: %d / %d words (%d KiB / 1024 KiB)"
          % (used, total, used * 2 // 1024))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--only", choices=sorted(ATLASES))
    args = parser.parse_args()
    for name in sorted(ATLASES):
        if args.only and args.only != name:
            continue
        build_one(name)


if __name__ == "__main__":
    main()
