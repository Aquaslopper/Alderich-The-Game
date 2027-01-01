#!/usr/bin/env python3
"""Normalise the AI-generated sprite sheets into exact-grid master PNG atlases.

The image generator emits large (2048x2048 / 2880x1440) RGB sheets.  This tool
slices them on their exact N x M grid, box-downsamples each cell to a chunky
16-bit pixel-art resolution, removes magenta edge bleed by excluding chroma-key
pixels from the box average, and upscales 2x with nearest neighbour so the
committed master atlases in assets/atlases/ are crisp, aligned, and ready for
tools/build_atlases.py.

Python standard library only (zlib + struct), so it runs on any host.
"""

from __future__ import annotations

import argparse
import struct
import zlib
from pathlib import Path
from typing import List, Sequence, Tuple

ROOT = Path(__file__).resolve().parent.parent
ATLAS_DIR = ROOT / "assets" / "atlases"

RGB = Tuple[int, int, int]

# (name, cols, rows, final cell width, final cell height, chroma key, pixel scale)
SPECS: Tuple[Tuple[str, int, int, int, int, bool, int], ...] = (
    ("hero", 4, 4, 64, 64, True, 2),
    ("enemy", 4, 3, 64, 64, True, 2),
    ("environment", 4, 4, 64, 64, False, 2),
    ("fx", 4, 2, 64, 64, True, 2),
    ("ui", 2, 2, 128, 64, True, 1),
)


def is_magenta(rgb: RGB) -> bool:
    """Core #FF00FF key plus the pink anti-aliased fringe around it."""
    r, g, b = rgb
    return ((r > 190 and g < 70 and b > 190) or
            (r > 110 and b > 110 and r - g > 45 and b - g > 45))


def png_chunk(tag: bytes, payload: bytes) -> bytes:
    return (struct.pack(">I", len(payload)) + tag + payload +
            struct.pack(">I", zlib.crc32(tag + payload) & 0xFFFFFFFF))


def read_png(path: Path) -> Tuple[int, int, List[RGB]]:
    """Decode 8-bit RGB/RGBA/grayscale PNGs with all five PNG scanline filters."""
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
        if filter_type == 1:    # Sub
            for i in range(channels, stride):
                line[i] = (line[i] + line[i - channels]) & 255
        elif filter_type == 2:  # Up
            for i in range(stride):
                line[i] = (line[i] + prev[i]) & 255
        elif filter_type == 3:  # Average
            for i in range(stride):
                left = line[i - channels] if i >= channels else 0
                line[i] = (line[i] + ((left + prev[i]) >> 1)) & 255
        elif filter_type == 4:  # Paeth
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


def box_cell(
    src: Sequence[RGB], src_w: int, src_h: int,
    x0: int, y0: int, cw: int, ch: int,
    out_w: int, out_h: int, chroma: bool
) -> List[RGB]:
    """Box-average one source cell into chunky intrinsic pixels (out_w x out_h)."""
    bg: RGB = (255, 0, 255)
    out: List[RGB] = []
    for oy in range(out_h):
        sy0 = y0 + (oy * ch) // out_h
        sy1 = y0 + ((oy + 1) * ch) // out_h
        for ox in range(out_w):
            sx0 = x0 + (ox * cw) // out_w
            sx1 = x0 + ((ox + 1) * cw) // out_w
            r = g = b = n = 0
            for sy in range(sy0, sy1):
                base = sy * src_w
                for sx in range(sx0, sx1):
                    cr, cg, cb = src[base + sx]
                    if chroma and is_magenta((cr, cg, cb)):
                        continue
                    r += cr
                    g += cg
                    b += cb
                    n += 1
            if n == 0:
                out.append(bg)
            else:
                avg = (r // n, g // n, b // n)
                # A block of mostly dark outline pixels with a few magenta
                # strays is still opaque; only snap true magenta averages.
                if chroma and is_magenta(avg):
                    out.append(bg)
                else:
                    out.append(avg)
    return out


def nearest_upscale(src: Sequence[RGB], w: int, h: int, scale: int) -> List[RGB]:
    out: List[RGB] = []
    for y in range(h * scale):
        row = src[(y // scale) * w:(y // scale + 1) * w]
        for x in range(w):
            out.extend([row[x]] * scale)
    return out


def build_master(
    name: str, cols: int, rows: int, cw: int, ch: int, chroma: bool, scale: int
) -> None:
    raw_path = ATLAS_DIR / ("raw_%s.png" % name)
    out_path = ATLAS_DIR / ("%s_atlas.png" % name)
    src_w, src_h, src = read_png(raw_path)
    cell_w = src_w // cols
    cell_h = src_h // rows
    # Intrinsic art resolution is the master cell size divided by the pixel
    # scale; nearest-neighbour upscaling gives crisp, uniform pixel blocks like
    # a real PS1 sprite.  Fine UI filigree keeps full resolution (scale 1).
    art_w, art_h = cw // scale, ch // scale
    atlas_w, atlas_h = cols * cw, rows * ch
    pixels: List[RGB] = [(255, 0, 255)] * (atlas_w * atlas_h)
    for row in range(rows):
        for col in range(cols):
            cell = box_cell(
                src, src_w, src_h,
                col * cell_w, row * cell_h, cell_w, cell_h,
                art_w, art_h, chroma
            )
            cell = nearest_upscale(cell, art_w, art_h, scale)
            for y in range(ch):
                dst = (row * ch + y) * atlas_w + col * cw
                pixels[dst:dst + cw] = cell[y * cw:(y + 1) * cw]
    write_rgb_png(out_path, atlas_w, atlas_h, pixels)
    print("%s: %dx%d from %s (%dx%d, %dx%d grid of %dx%d) -> %s"
          % (name, atlas_w, atlas_h, raw_path.name, src_w, src_h,
             cols, rows, cw, ch, out_path.name))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--only", choices=[s[0] for s in SPECS])
    args = parser.parse_args()
    for name, cols, rows, cw, ch, chroma, scale in SPECS:
        if args.only and args.only != name:
            continue
        build_master(name, cols, rows, cw, ch, chroma, scale)


if __name__ == "__main__":
    main()
